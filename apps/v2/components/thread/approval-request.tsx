import { firstLines } from "@/lib/approval-details";
import type { FieldValue, RequestedAction, RequestField } from "@/lib/approval-request";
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

function Fields({ fields }: { fields: RequestField[] }) {
  return (
    <dl className="mt-1 min-w-0 space-y-1 text-[13px]/[18px]">
      {fields.map(({ label, value }, at) => (
        <div key={at} className="min-w-0 [overflow-wrap:anywhere]">
          <dt className="inline text-muted-foreground">{label}: </dt>
          <dd className={"shown" in value ? "inline whitespace-pre-wrap" : "min-w-0"}>
            <Value value={value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Value({ value }: { value: FieldValue }) {
  if ("shown" in value) {
    return (
      <>
        {value.shown}
        {value.more ? <RestOfText {...value.more} /> : null}
      </>
    );
  }
  if ("fields" in value) {
    return (
      <div className="border-l border-border pl-2.5">
        <Fields fields={value.fields} />
      </div>
    );
  }
  return (
    <ul className="min-w-0 space-y-0.5 border-l border-border pl-2.5">
      {value.items.map((item, at) => (
        <li key={at} className="min-w-0 whitespace-pre-wrap">
          <Value value={item} />
        </li>
      ))}
    </ul>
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
