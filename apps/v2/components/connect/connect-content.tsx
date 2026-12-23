import {
  CONNECT_APPS,
  CONNECT_CAPABILITIES,
  CONNECT_EXAMPLES,
  FES_MCP_URL,
} from "@/lib/connect";
import { Lede, PageTitle } from "@/components/marketing/page-blocks";
import { CopyUrl } from "./copy-url";

const sectionTitle =
  "text-[22px] font-semibold leading-[1.15] tracking-tight sm:text-[26px]";
const body =
  "text-[15px] leading-relaxed text-neutral-600 dark:text-neutral-400";

export function ConnectContent() {
  return (
    <article>
      <PageTitle quiet>Use FES in ChatGPT or Claude</PageTitle>
      <Lede>
        Already pay for ChatGPT or Claude? Add the FES Directory to it and ask
        who fixes your equipment, right where you already chat.
      </Lede>

      <section aria-labelledby="connect-address" className="mt-10 max-w-2xl">
        <h2 id="connect-address" className="text-sm font-medium text-neutral-500">
          The address to paste
        </h2>
        <div className="mt-2">
          <CopyUrl url={FES_MCP_URL} />
        </div>
      </section>

      <div className="mt-8 grid gap-6 sm:grid-cols-2">
        {CONNECT_APPS.map((app) => (
          <section
            key={app.id}
            aria-labelledby={`connect-${app.id}`}
            className="rounded-3xl bg-white p-6 ring-1 ring-black/10 dark:bg-white/5 dark:ring-white/12"
          >
            <h2 id={`connect-${app.id}`} className={sectionTitle}>
              {app.name}
            </h2>
            <ol className="mt-4 list-decimal space-y-2 pl-5 text-[15px] leading-relaxed text-neutral-700 marker:text-neutral-400 dark:text-neutral-300">
              {app.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            <p className="mt-4 text-[13px] leading-relaxed text-neutral-500">
              {app.note}
            </p>
          </section>
        ))}
      </div>

      <section aria-labelledby="connect-can-do" className="mt-14 max-w-2xl">
        <h2 id="connect-can-do" className={sectionTitle}>
          What it can do
        </h2>
        <ul className={`mt-4 list-disc space-y-1.5 pl-5 ${body}`}>
          {CONNECT_CAPABILITIES.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <p className={`mt-6 ${body}`}>Try asking:</p>
        <ul className="mt-2 space-y-2">
          {CONNECT_EXAMPLES.map((example) => (
            <li
              key={example}
              className="w-fit rounded-2xl bg-black/4 px-4 py-2 text-[15px] text-neutral-800 dark:bg-white/7 dark:text-neutral-200"
            >
              {example}
            </li>
          ))}
        </ul>
        <p className={`mt-6 ${body}`}>
          Listings show what each source says. A company saying it services a
          brand is its own claim, and coverage is marked unconfirmed when no
          service area is on file. Call to confirm before you book.
        </p>
      </section>

      <section aria-labelledby="connect-privacy" className="mt-14 max-w-2xl">
        <h2 id="connect-privacy" className={sectionTitle}>
          Privacy
        </h2>
        <ul className={`mt-4 list-disc space-y-1.5 pl-5 ${body}`}>
          <li>Read-only. It can look things up but can&apos;t change anything.</li>
          <li>
            Public directory data only: the same listings anyone can see on
            fes.directory.
          </li>
          <li>
            No login and no account. Nothing from your FES AI account or your
            chats is shared.
          </li>
          <li>
            Your AI app sends the details of each search, like a ZIP code or a
            brand, to fes.directory to look them up.
          </li>
        </ul>
      </section>
    </article>
  );
}
