import { teamErrorText } from "@/lib/team-access";
import { showToast } from "@/lib/toasts";

/** Shows why a change failed. */
export const say = (what: string) => (error: unknown) => {
  showToast(teamErrorText(error, `${what} Try again.`));
};

/** say, then rejects so the control that asked can reset. */
export const sayAndReject = (what: string) => (error: unknown): never => {
  say(what)(error);
  throw error;
};
