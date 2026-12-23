export interface Totals {
  votes: number;
  sum: number;
}

/**
 * Every film starts as if ten people had given it 6.5. Three friends voting 10 do not put a
 * film first, and the more people vote, the less this start matters.
 *
 * Both numbers are constants on purpose: if 6.5 followed the real average of the catalogue,
 * each vote would move every film a little.
 */
const PRIOR_VOTES = 10;
const PRIOR_MEAN = 6.5;

export const average = ({ votes, sum }: Totals): number => (votes > 0 ? sum / votes : 0);

export const weighted = ({ votes, sum }: Totals): number =>
  votes > 0 ? (sum + PRIOR_VOTES * PRIOR_MEAN) / (votes + PRIOR_VOTES) : 0;
