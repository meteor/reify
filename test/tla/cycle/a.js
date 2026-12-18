import { getName } from "./b";
global.cycleEvents.push("a");
export const name = "a";
export function fromB() {
  return getName();
}
