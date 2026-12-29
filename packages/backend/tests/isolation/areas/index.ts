import type { Area } from "../lib/cases";
import { agents } from "./agents";
import { attachments } from "./attachments";
import { billing } from "./billing";
import { chats } from "./chats";
import { documents } from "./documents";
import { freeMessages } from "./freeMessages";
import { liveData } from "./liveData";
import { lockedChats } from "./lockedChats";
import { membership } from "./membership";
import { messages } from "./messages";
import { moduleRights } from "./moduleRights";
import { orders } from "./orders";
import { search } from "./search";
import { serviceRequests } from "./serviceRequests";
import { storeSearch } from "./storeSearch";
import { summaries } from "./summaries";
import { teams } from "./teams";
import { workspaceKeys } from "./workspaceKeys";

export const AREAS: Area[] = [
  agents, attachments, billing, chats, documents, freeMessages, liveData, lockedChats, membership, messages,
  moduleRights, orders, search, serviceRequests, storeSearch, summaries, teams, workspaceKeys,
];
