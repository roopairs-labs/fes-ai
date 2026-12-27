import type { Area } from "../lib/cases";
import { chats } from "./chats";
import { freeMessages } from "./freeMessages";
import { membership } from "./membership";
import { messages } from "./messages";
import { moduleRights } from "./moduleRights";
import { orders } from "./orders";
import { serviceRequests } from "./serviceRequests";
import { teams } from "./teams";

export const AREAS: Area[] = [chats, freeMessages, membership, messages, moduleRights, orders, serviceRequests, teams];
