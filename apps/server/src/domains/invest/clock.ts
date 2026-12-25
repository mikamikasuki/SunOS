/** One clock for the investment module. INVEST_NOW pins "now" so recorded fixtures replay with identical requests. */
export const nowMs = () => (process.env.INVEST_NOW ? Date.parse(process.env.INVEST_NOW) : Date.now());
export const nowDate = () => new Date(nowMs());
export const todayIso = () => nowDate().toISOString().slice(0, 10);
