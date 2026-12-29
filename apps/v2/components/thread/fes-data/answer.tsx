import type { FesDataAnswer } from "@whirl/backend/convex/fesData/sheet/types";

import { FesPill } from "../fes/fes-ui";
import { Quote } from "./quote";
import { SourceLine } from "./source-line";

/* The three kinds of answer, each looking like what it is: a value with its
   source and date, a question still to be answered, or plainly not known. */
export function Answer({ answer, quoted }: { answer: FesDataAnswer; quoted?: boolean }) {
  if (answer.certainty === "confirmed") {
    return (
      <div className="flex flex-col gap-0.5">
        {quoted ? <Quote text={answer.text} /> : <p className="text-[13.5px]/5 break-words">{answer.text}</p>}
        <SourceLine source={answer.source} checkedAt={answer.checkedAt} />
      </div>
    );
  }

  if (answer.certainty === "depends_on") {
    return (
      <div className="flex flex-col items-start gap-1">
        <FesPill tone="warm">Depends on {answer.on}</FesPill>
        <p className="text-[13.5px]/5 font-medium break-words">{answer.question}</p>
        {answer.options.length > 0 && (
          <ul aria-label="Possible answers" className="flex flex-col gap-1 text-[12.5px]/4 text-muted-foreground">
            {answer.options.map((option, index) =>
              option.answer ? (
                <li key={index} className="border-l-2 border-border pl-2.5 break-words">
                  <p>{option.label}</p>
                  <div className="text-foreground">
                    <Answer answer={option.answer} />
                  </div>
                </li>
              ) : (
                <li key={index} className="break-words">
                  {option.label}
                </li>
              ),
            )}
          </ul>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <FesPill>Not known</FesPill>
      <p className="text-[13px]/5 break-words">{answer.reason}</p>
      {answer.claims.length > 0 && (
        <ul aria-label="What each source says" className="flex flex-col gap-1">
          {answer.claims.map((claim, index) => (
            <li key={index} className="border-l-2 border-border pl-2.5">
              <p className="text-[13px]/5 break-words">{claim.text}</p>
              <SourceLine source={claim.source} checkedAt={claim.checkedAt} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
