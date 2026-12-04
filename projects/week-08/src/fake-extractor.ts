import type { Candidate } from "./types.js";
// Test fixture, not natural language extraction or authentication.
export function fakeExtract(event: Readonly<Candidate>): Candidate { return { ...event }; }
