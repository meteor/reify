export let $ = 1, café = 2, 名 = 3, n = 4;
export function shadow($) {
  return ++$;
}
export function update() {
  café++;
  名++;
  n++;
  return $++;
}
