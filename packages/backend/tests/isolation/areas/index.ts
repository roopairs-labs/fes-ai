import type { Area } from "../lib/cases";
import { agents } from "./agents";
import { chats } from "./chats";
import { documents } from "./documents";
import { freeMessages } from "./freeMessages";
import { lockedChats } from "./lockedChats";
import { membership } from "./membership";
import { messages } from "./messages";
import { moduleRights } from "./moduleRights";
import { orders } from "./orders";
import { serviceRequests } from "./serviceRequests";
import { teams } from "./teams";

export const AREAS: Area[] = [
  agents, chats, documents, freeMessages, lockedChats, membership, messages, moduleRights, orders, serviceRequests, teams,
];
