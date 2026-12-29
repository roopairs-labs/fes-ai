import { useId } from "react";

import { firstLines } from "@/lib/approval-details";
import type { RequestedAction } from "@/lib/approval-request";
import type { FieldValue, RequestField } from "@/lib/approval-request-values";
import type { MessagePhase } from "@/lib/messages";
import { RestOfText } from "./approval-details";

/* The plain part of an approval card: each action, who gets it and what it
   says (lib/approval-request.ts), and what the app itself says about it. */

export function RequestedActions({ actions, account }: { actions: RequestedAction[]; account?: string }) {
  return (
    <>
      <ul className="mt-2 min-w-0 space-y-2 text-sm text-foreground">
        {actions.map(({ line, fields, toUnknown }, at) => (
          <li key={at} className="min-w-0">
            <p className="min-w-0 font-medium [overflow-wrap:anywhere]">
              {line}
              {account && actions.length === 1 ? <OnAccount account={account} /> : null}
            </p>
            {fields.length > 0 ? <Fields fields={fields} /> : null}
            {toUnknown ? (
              <p className="mt-1 text-[12.5px]/[18px] text-amber-700 dark:text-amber-300">
                The request doesn&apos;t say who this goes to.
              </p>
            ) : null}
          </li>
        ))}
      </ul>
      {account && actions.length > 1 ? (
        <p className="mt-2 min-w-0 text-[12.5px]/[18px] text-muted-foreground [overflow-wrap:anywhere]">
          Account: {account}
        </p>
      ) : null}
    </>
  );
}

function OnAccount({ account }: { account: string }) {
  return <span className="font-normal text-muted-foreground"> ({account})</span>;
}

export function Fields({ fields, parentName }: { fields: RequestField[]; parentName?: string }) {
  return (
    <dl className="mt-1 min-w-0 space-y-1 text-[13px]/[18px]">
      {fields.map((field, at) => (
        <div key={at} className="min-w-0 [overflow-wrap:anywhere]">
          <dt className="inline text-muted-foreground">
            {field.trail ? <span>{field.trail} › </span> : null}
            <span>{field.label}:</span>{" "}
          </dt>
          <dd className={!field.current && "shown" in field.value && !field.value.scroll ? "inline" : "min-w-0"}>
            <FieldContents field={field} parentName={parentName} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function FieldContents({ field, parentName }: { field: RequestField; parentName?: string }) {
  const { label, trail, value, current } = field;
  const name = [parentName, trail, label].filter(Boolean).join(" › ");
  if (!current) return <Value value={value} name={name} />;
  return (
    <dl className="my-1 min-w-0 space-y-1 border-l border-border pl-2.5">
      <div>
        <dt className="inline text-muted-foreground">Current (reported by the app): </dt>
        <dd className={"shown" in current && !current.scroll ? "inline" : "min-w-0"}>
          <Value value={current} name={`${name}, current`} />
        </dd>
      </div>
      <div>
        <dt className="inline text-muted-foreground">Requested: </dt>
        <dd className={"shown" in value && !value.scroll ? "inline" : "min-w-0"}>
          <Value value={value} name={`${name}, requested`} />
        </dd>
      </div>
    </dl>
  );
}

function Value({ value, name }: { value: FieldValue; name: string }) {
  if ("shown" in value) {
    return value.scroll ? (
      <ScrollableValue name={name} text={value.shown} />
    ) : <span className="whitespace-pre-wrap">{value.shown}</span>;
  }
  if ("fields" in value) {
    return (
      <div className="border-l border-border pl-2.5">
        <Fields fields={value.fields} parentName={name} />
      </div>
    );
  }
  return (
    <ol className="min-w-0 list-decimal space-y-0.5 border-l border-border pl-6" aria-label={name}>
      {value.items.map((item, at) => (
        <li key={at} className="min-w-0">
          <FieldContents field={item} parentName={name} />
        </li>
      ))}
    </ol>
  );
}

function ScrollableValue({ name, text }: { name: string; text: string }) {
  const hint = useId();
  return (
    <>
      <div
        role="region"
        aria-label={name}
        aria-describedby={hint}
        tabIndex={0}
        className="my-1 max-h-36 min-w-0 overflow-auto rounded-md bg-background/60 px-2 py-1.5 whitespace-pre-wrap focus-visible:outline-2 focus-visible:outline-ring"
      >
        {text}
      </div>
      <p id={hint} className="mb-1 text-[11.5px]/4 text-muted-foreground">
        Scroll to read the full value.
      </p>
    </>
  );
}

/** The app's title and description of its tool, in quotes: anyone can run a
 *  server and write what they like there. */
export function AppsOwnWords({ app, says }: { app: string; says: NonNullable<MessagePhase["appSays"]> }) {
  const words = [says.title, says.description].filter(Boolean).join(": ");
  const long = firstLines(words);
  return (
    <p className="mt-2 min-w-0 text-[12.5px]/[18px] text-muted-foreground [overflow-wrap:anywhere]">
      {app} says: “{long ? long.shown : words}
      {long ? <RestOfText rest={long.rest} count={long.count} /> : null}”
    </p>
  );
}

export function Reaches({ people: [first, ...others] }: { people: string[] }) {
  return (
    <p className="mt-2.5 min-w-0 text-[12.5px]/[18px] text-foreground [overflow-wrap:anywhere]">
      <span className="text-muted-foreground">Goes to </span>
      <span className="font-medium">{first}</span>
      {others.length > 0 ? ` and ${others.length} ${others.length === 1 ? "other" : "others"}` : null}
    </p>
  );
}
