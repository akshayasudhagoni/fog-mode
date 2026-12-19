import React, { useMemo, useState } from "react";
import {
  evaluateJourneyReliability,
  AVAILABILITY_DISCLAIMER
} from "../utils/reliabilityEngine.js";
import { planAlternativeConnections } from "../utils/alternativePlanner.js";

export default function ReliabilityInsights({
  journey,
  candidateRoutes = [],
  destinationCode = "",
  translations = {}
}) {
  const [minSuccessProb, setMinSuccessProb] = useState(0.75);

  const reliability = useMemo(() => evaluateJourneyReliability(journey), [journey]);
  const plan = useMemo(
    () => planAlternativeConnections(journey, candidateRoutes, minSuccessProb),
    [journey, candidateRoutes, minSuccessProb]
  );

  const reasons = (reliability.reasons || []).slice(0, 2);
  const disclaimerText = translations.availabilityDisclaimer || AVAILABILITY_DISCLAIMER;
  const pct = Math.round(minSuccessProb * 100);

  return (
    <section className="reliability-panel reliability-insights-card">
      <div className="panel-header-row">
        <div>
          <h3 className="reliability-heading">
            {translations.chanceToMakeTrip || "Chance of making all connections"}:{" "}
            {(reliability.journeySuccessProb * 100).toFixed(0)}%
          </h3>
          <p className="inline-disclaimer">{disclaimerText}</p>
        </div>
      </div>

      <label className="threshold-control">
        <span className="threshold-label">
          {translations.minReliabilityLabel || "Min reliability"}: {pct}%
        </span>
        <input
          type="range"
          className="reliability-slider"
          min="0.4"
          max="0.95"
          step="0.05"
          value={minSuccessProb}
          onChange={(e) => setMinSuccessProb(Number(e.target.value))}
          style={{ "--slider-pct": `${((minSuccessProb - 0.4) / (0.95 - 0.4)) * 100}%` }}
        />
      </label>

      {plan.recommendedReplacement && (
        <div className="replacement-card">
          <strong>{translations.suggestedReplacement || "Suggested Replacement"}:</strong>{" "}
          {plan.recommendedReplacement.title} (
          {(plan.recommendedReplacement.reliabilityProb * 100).toFixed(0)}%{" "}
          {translations.reliableLabel || "reliable"},{" "}
          {plan.recommendedReplacement.transfers} {translations.transfersLabel || "transfer(s)"}
          {plan.recommendedReplacement.arrivalTime && plan.recommendedReplacement.arrivalTime !== "—"
            ? `, ${translations.arrivesAt || "arrives"} ${plan.recommendedReplacement.arrivalTime}${destinationCode ? ` (${destinationCode})` : ""}`
            : ""}
          {typeof plan.recommendedReplacement.extraJourneyMins === "number"
            ? `, ${plan.recommendedReplacement.extraJourneyMins >= 0 ? "+" : ""}${plan.recommendedReplacement.extraJourneyMins}m`
            : ""}
          )
        </div>
      )}

      {plan.alternatives.length > 0 && (
        <div className="alternatives-block">
          <p className="table-disclaimer">{disclaimerText}</p>
          <div className="replacement-table-wrap">
            <table className="replacement-table">
              <thead>
                <tr>
                  <th>{translations.optionCol || "Option"}</th>
                  <th className="num">{translations.reliabilityCol || "Reliability"}</th>
                  <th className="num">{translations.transfersCol || "Transfers"}</th>
                  <th>
                    {translations.arrivalCol || "Arrival"}
                    {destinationCode ? ` (${destinationCode})` : ""}
                  </th>
                  <th className="num">{translations.extraTimeCol || "Extra Time"}</th>
                  <th className="num">{translations.stationChangeCol || "Station Change"}</th>
                </tr>
              </thead>
              <tbody>
                {plan.alternatives.map((alt) => (
                  <tr key={alt.id || alt.title}>
                    <td className="option-cell">{alt.title}</td>
                    <td className="num">{(alt.reliabilityProb * 100).toFixed(0)}%</td>
                    <td className="num">{alt.transfers}</td>
                    <td className="arrival-cell">
                      {alt.arrivalTime && alt.arrivalTime !== "—" ? (
                        destinationCode ? (
                          <span className="arrival-stack">
                            <span>{alt.arrivalTime}</span>
                            <span className="arrival-arrow">→</span>
                            <span>{destinationCode}</span>
                          </span>
                        ) : (
                          alt.arrivalTime
                        )
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="num">
                      {typeof alt.extraJourneyMins === "number"
                        ? alt.extraJourneyMins >= 0
                          ? `+${alt.extraJourneyMins}m`
                          : `${alt.extraJourneyMins}m`
                        : "—"}
                    </td>
                    <td className="num">
                      {alt.changesStations ? translations.yesLabel || "Yes" : translations.noLabel || "No"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}