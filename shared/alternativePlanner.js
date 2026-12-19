import { evaluateJourneyReliability } from "./reliabilityEngine.js";

export const AVAILABILITY_DISCLAIMER =
  "Schedule/reliability estimate only — live berth & seat availability not confirmed.";

export function planAlternativeConnections(
  originalJourney = {},
  candidateRoutes = [],
  minSuccessProb = 0.75,
  options = {}
) {
  const origEval = evaluateJourneyReliability(originalJourney, options);
  const origDuration = Number(originalJourney.totalDurationMins || 0);

  const ranked = (Array.isArray(candidateRoutes) ? candidateRoutes : [])
    .map((route) => {
      const evaluation = evaluateJourneyReliability(route, options);
      const transfers = Math.max(0, (route.legs?.length || 1) - 1);
      const hasDuration =
        Number.isFinite(Number(route.totalDurationMins)) &&
        Number.isFinite(Number(originalJourney.totalDurationMins));
      const extraJourneyMins = hasDuration
        ? Number(route.totalDurationMins) - origDuration
        : null;
      const changesStations = (route.connections || []).some((c) => Boolean(c.crossStation));

      return {
        ...route,
        transfers,
        changesStations,
        extraJourneyMins,
        reliabilityProb: evaluation.journeySuccessProb,
        meetsThreshold: evaluation.journeySuccessProb >= minSuccessProb,
        riskReasons: evaluation.riskReasons || evaluation.reasons || [],
        availabilityDisclaimer: AVAILABILITY_DISCLAIMER
      };
    })
    .sort((a, b) => {
      if (b.reliabilityProb !== a.reliabilityProb) return b.reliabilityProb - a.reliabilityProb;
      if (a.transfers !== b.transfers) return a.transfers - b.transfers;
      return String(a.arrivalTime || "").localeCompare(String(b.arrivalTime || ""));
    });

  const recommendedReplacement =
    origEval.journeySuccessProb < minSuccessProb
      ? ranked.find((r) => r.meetsThreshold) || ranked[0] || null
      : null;

  return {
    originalReliabilityProb: origEval.journeySuccessProb,
    recommendedReplacement,
    alternatives: ranked,
    availabilityDisclaimer: AVAILABILITY_DISCLAIMER
  };
}