import { name } from "./a";
global.cycleEvents.push("b:start");
await 0;
global.cycleEvents.push("b:end");
export function getName() {
  return name;
}
