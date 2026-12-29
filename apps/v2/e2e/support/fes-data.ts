import contract from "../../../../packages/backend/convex/fesData/contract/fes-data-contract.v1.json";
import { createMock } from "../../../../packages/backend/convex/fesData/contract/mock";

/* FES Data, answered from the contract's own made-up examples. */

export const FES_DATA_HOST = "fes-data.test";

/** Turns FES Data on, which is off in production. That is for the whole
 *  backend, so the tests that need it get a run of their own. */
export const FES_DATA_ENV = {
  FES_DATA_ENABLED: "on",
  FES_DATA_URL: `https://${FES_DATA_HOST}`,
  FES_DATA_KEY: "browser-fixture-only",
};

const mock = createMock(contract);

export const answerFesData = (request: Request): Response => mock.fetch(request);
