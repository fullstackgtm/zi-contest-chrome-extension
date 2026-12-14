// ES module exports for the same model used by Chrome's classic content scripts.
import "./model.js";
export const {
  TIERS, tierFor, rangeText, badgeFor, kindFor, compactCount, compactMoney, relevance, sameCompany,
} = globalThis.LinkedXModel;
