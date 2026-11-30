// Node-locks set in Study: at a state key, the strategy the acting player
// must play there ({ actions: [actionKey], freqs: [per action, 1326 values] }).
// The solver plays them exactly and adapts everything else. They last for
// the session, like the solutions.
const locks = new Map();

export const lockAt = (key) => locks.get(key) || null;
export const setLock = (key, actions, freqs) => { locks.set(key, { actions, freqs }); };
export const clearLock = (key) => { locks.delete(key); };

const under = (key, prefix) => key === prefix || key.startsWith(prefix + '|');
// The locks inside the subgame that starts at this key, as the solver takes them.
export function locksUnder(prefix) {
  const out = {};
  for (const [k, v] of locks) if (under(k, prefix)) out[k] = v;
  return out;
}
export const lockKeysUnder = (prefix) => [...locks.keys()].filter((k) => under(k, prefix));
