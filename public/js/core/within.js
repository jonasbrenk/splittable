/** `promise`, or a TypeError when it has not settled after `ms`. */
export function within(promise, ms) {
  let timer;
  const late = new Promise((_, no) => (timer = setTimeout(() => no(new TypeError('timeout')), ms)));
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}
