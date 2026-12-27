import type { Area } from "../lib/cases";
import { freeMessages } from "./freeMessages";
import { membership } from "./membership";
import { moduleRights } from "./moduleRights";
import { orders } from "./orders";
import { serviceRequests } from "./serviceRequests";
import { teams } from "./teams";

export const AREAS: Area[] = [freeMessages, membership, moduleRights, orders, serviceRequests, teams];
