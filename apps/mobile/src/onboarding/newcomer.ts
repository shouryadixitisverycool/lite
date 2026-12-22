import { castCrew, type Person } from "@/stage/people";

/** You before there's an account: the same body and colour you'll have after. */
export const NEWCOMER_ID = "newcomer";
export const NEWCOMER = castCrew(NEWCOMER_ID, []).get(NEWCOMER_ID) as Person;
