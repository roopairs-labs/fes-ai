import { createRequire } from "node:module";
import path from "node:path";
import type * as TS from "typescript";

export type Node = {
  id: string;
  file: string;
  name: string;
  line: number;
  lines: number;
  exported: boolean;
  /** The builder that registered it, for Convex functions. */
  convex?: string;
};
type Ref = { file: string; line: number; from: string };

const BUILDER = /^(?:(?:public|internal|existingSeat)?(?:Query|Mutation|Action|HttpAction)|(?:query|mutation|action|httpAction)(?:Generic)?|internal(?:Query|Mutation|Action)Generic)$/;
const CONVEX = "packages/backend/convex/";

export function buildGraph(repo: string, files: string[]) {
  const ts: typeof TS = createRequire(path.join(repo, "apps/v2/package.json"))("typescript");
  const abs = (file: string) => path.join(repo, file);
  const rel = (file: string) => path.relative(repo, file);
  const known = new Set(files);

  const options: TS.CompilerOptions = {
    allowJs: true,
    jsx: ts.JsxEmit.ReactJSX,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ESNext,
    lib: ["lib.esnext.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    types: [],
    noEmit: true,
    skipLibCheck: true,
    strict: true,
  };
  const host = ts.createCompilerHost(options);
  const locate = (base: string) => {
    const stem = base.replace(/\.(?:m?js|tsx?)$/, "");
    for (const candidate of [base, ...[stem, base].flatMap((b) => [`${b}.ts`, `${b}.tsx`, `${b}.mjs`, `${b}/index.ts`, `${b}/index.tsx`])]) {
      if (known.has(rel(candidate))) return candidate;
    }
  };
  /* Only workspace code is resolved: packages from npm can't hold a reference
     back into this repo, and leaving them out keeps the scan to seconds. */
  const resolve = (spec: string, from: string) => {
    if (spec.startsWith("@/")) return locate(path.join(repo, "apps/v2", spec.slice(2)));
    if (spec.startsWith("~/")) return locate(path.join(repo, "apps/console/src", spec.slice(2)));
    if (spec.startsWith("@whirl/backend/")) return locate(path.join(repo, "packages/backend", spec.slice("@whirl/backend/".length)));
    if (spec === "@fes/connectors") return locate(path.join(repo, "packages/connectors/src/index.ts"));
    if (spec.startsWith(".")) return locate(path.resolve(path.dirname(from), spec));
  };
  host.resolveModuleNameLiterals = (literals, from) =>
    literals.map(({ text }) => {
      const hit = resolve(text, from);
      return { resolvedModule: hit ? { resolvedFileName: hit, extension: path.extname(hit), isExternalLibraryImport: false } : undefined };
    });
  const program = ts.createProgram(files.map(abs), options, host);
  const checker = program.getTypeChecker();

  const nodes = new Map<string, Node>();
  const byDeclaration = new Map<TS.Node, string>();
  const convexIds = new Map<string, string>();
  const edges = new Map<string, Set<string>>();
  const refs = new Map<string, Ref[]>();
  const sources = files.map((file) => program.getSourceFile(abs(file))!).filter(Boolean);
  const sideEffects = (file: string) => `${file}#<side effects>`;

  const link = (from: string, to: string, source: TS.SourceFile, at: TS.Node) => {
    if (from === to) return;
    (edges.get(from) ?? edges.set(from, new Set()).get(from)!).add(to);
    (refs.get(to) ?? refs.set(to, []).get(to)!).push({
      file: rel(source.fileName),
      line: source.getLineAndCharacterOfPosition(at.getStart(source)).line + 1,
      from,
    });
  };

  const bindingNames = (name: TS.BindingName): TS.Identifier[] =>
    ts.isIdentifier(name) ? [name] : name.elements.flatMap((el) => (ts.isBindingElement(el) ? bindingNames(el.name) : []));

  for (const source of sources) {
    const file = rel(source.fileName);
    const moduleSymbol = checker.getSymbolAtLocation(source);
    const exportedDeclarations = new Set<TS.Node>();
    for (const symbol of moduleSymbol ? checker.getExportsOfModule(moduleSymbol) : []) {
      const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      for (const declaration of target.declarations ?? []) exportedDeclarations.add(declaration);
    }
    const add = (declaration: TS.Node, name: string, span: TS.Node, convex?: string) => {
      const id = `${file}#${name}`;
      byDeclaration.set(declaration, id);
      if (nodes.has(id)) return;
      const start = source.getLineAndCharacterOfPosition(span.getStart(source)).line;
      const end = source.getLineAndCharacterOfPosition(span.getEnd()).line;
      nodes.set(id, { id, file, name, line: start + 1, lines: end - start + 1, exported: exportedDeclarations.has(declaration), convex });
      if (convex) convexIds.set(`${file.slice(CONVEX.length).replace(/\.ts$/, "")}:${name}`, id);
    };
    nodes.set(sideEffects(file), { id: sideEffects(file), file, name: "<side effects>", line: 1, lines: 0, exported: false });
    for (const statement of source.statements) {
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          const init = declaration.initializer;
          const callee = init && ts.isCallExpression(init) && ts.isIdentifier(init.expression) ? init.expression.text : "";
          for (const name of bindingNames(declaration.name)) {
            const owner = ts.isIdentifier(declaration.name) ? declaration : name.parent;
            const isFunction = file.startsWith(CONVEX) && exportedDeclarations.has(owner) && BUILDER.test(callee);
            /* autumn.ts re-exports the billing library's own registered functions. */
            const fromLibrary = init && ts.isPropertyAccessExpression(init) && init.expression.getText(source) === "clientApi";
            add(owner, name.text, statement, isFunction ? callee : fromLibrary ? "autumn" : undefined);
          }
        }
      } else if (
        (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement) || ts.isEnumDeclaration(statement))
      ) {
        add(statement, statement.name?.text ?? "default", statement);
      } else if (ts.isExportAssignment(statement)) {
        exportedDeclarations.add(statement);
        add(statement, "default", statement);
      }
    }
  }

  const ownerOf = (node: TS.Node): string => {
    const file = rel(node.getSourceFile().fileName);
    let found: string | undefined;
    for (let at: TS.Node | undefined = node; at && !ts.isSourceFile(at); at = at.parent) found = byDeclaration.get(at) ?? found;
    return found ?? sideEffects(file);
  };
  const targetsOf = (symbol: TS.Symbol | undefined): string[] => {
    if (!symbol) return [];
    const real = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    return (real.declarations ?? []).flatMap((declaration) => byDeclaration.get(declaration) ?? []);
  };
  const exportsOf = (symbol: TS.Symbol) => checker.getExportsOfModule(symbol).flatMap(targetsOf);

  /** `api.a.b.fn` and `internal.a.b.fn` are untyped paths here, so they are matched by name. */
  const convexTargets = (node: TS.Identifier): string[] => {
    const parts: string[] = [];
    let at: TS.Node = node;
    while (ts.isPropertyAccessExpression(at.parent) && at.parent.expression === at) {
      at = at.parent;
      parts.push((at as TS.PropertyAccessExpression).name.text);
    }
    for (let cut = parts.length; cut > 1; cut -= 1) {
      const hit = convexIds.get(`${parts.slice(0, cut - 1).join("/")}:${parts[cut - 1]}`);
      if (hit) return [hit];
    }
    if (!parts.length) return [];
    const prefix = `${parts.join("/")}`;
    const parent = at.parent;
    const picked =
      ts.isVariableDeclaration(parent) && ts.isObjectBindingPattern(parent.name)
        ? parent.name.elements.map((el) => (el.propertyName ?? el.name).getText())
        : undefined;
    return [...convexIds].filter(([key]) => (picked ? picked.some((name) => key === `${prefix}:${name}`) : key.startsWith(`${prefix}:`) || key.startsWith(`${prefix}/`))).map(([, id]) => id);
  };

  for (const source of sources) {
    const visit = (node: TS.Node) => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const spec = node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) ? resolve(node.moduleSpecifier.text, source.fileName) : undefined;
        if (spec) link(sideEffects(rel(source.fileName)), sideEffects(rel(spec)), source, node);
        return;
      }
      if (ts.isStringLiteral(node) && convexIds.has(node.text)) link(ownerOf(node), convexIds.get(node.text)!, source, node);
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
        const symbol = checker.getSymbolAtLocation(node.arguments[0]);
        const fallback = symbol && checker.getExportsOfModule(symbol).find((entry) => entry.escapedName === "default");
        for (const target of targetsOf(fallback)) link(ownerOf(node), target, source, node);
      }
      if (ts.isImportTypeNode(node) && !node.qualifier && ts.isLiteralTypeNode(node.argument)) {
        const symbol = checker.getSymbolAtLocation(node.argument.literal);
        const accessed = ts.isIndexedAccessTypeNode(node.parent) && ts.isLiteralTypeNode(node.parent.indexType) && ts.isStringLiteral(node.parent.indexType.literal) ? node.parent.indexType.literal.text : undefined;
        if (symbol) {
          const wanted = accessed ? checker.getExportsOfModule(symbol).filter((entry) => entry.escapedName === accessed).flatMap(targetsOf) : exportsOf(symbol);
          for (const target of wanted) link(ownerOf(node), target, source, node);
        }
      }
      if (ts.isObjectBindingPattern(node)) {
        const type = checker.getTypeAtLocation(node);
        for (const element of node.elements) {
          for (const target of targetsOf(type.getProperty((element.propertyName ?? element.name).getText(source)))) link(ownerOf(node), target, source, element);
        }
      }
      if (ts.isIdentifier(node)) {
        const owner = ownerOf(node);
        if ((node.text === "api" || node.text === "internal" || node.text === "anyApi") && ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node) {
          for (const target of convexTargets(node)) link(owner, target, source, node);
        }
        const symbol = ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
        const real = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
        if (real && real.flags & ts.SymbolFlags.ValueModule && !(ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node) && !(ts.isQualifiedName(node.parent) && node.parent.left === node)) {
          for (const target of exportsOf(real)) link(owner, target, source, node);
        }
        for (const target of targetsOf(symbol)) link(owner, target, source, node);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  /* A reachable declaration loads its file, which runs that file's top level. */
  for (const node of nodes.values()) {
    if (node.name !== "<side effects>") (edges.get(node.id) ?? edges.set(node.id, new Set()).get(node.id)!).add(sideEffects(node.file));
  }
  return { nodes, edges, refs };
}
