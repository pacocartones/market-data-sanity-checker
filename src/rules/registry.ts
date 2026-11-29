import type { Rule } from './types'
import { splitNotAdjusted } from './price/split-not-adjusted'
import { returnSpike } from './price/return-spike'
import { priceNonpositive } from './price/price-nonpositive'
import { insufficientData } from './price/insufficient-data'
import { ohlcInconsistent } from './price/ohlc-inconsistent'
import { volumeNegative } from './price/volume-negative'
import { zeroVolumeMoved } from './price/zero-volume-moved'
import { tsDuplicated } from './price/ts-duplicated'
import { tsUnordered } from './price/ts-unordered'
import { barMissing } from './price/bar-missing'
import { barOnWeekend } from './price/bar-on-weekend'
import { priceSpikeIntraday } from './price/price-spike-intraday'
import { stalePrice } from './price/stale-price'
import { currencyScaleSuspect } from './price/currency-scale-suspect'
import { divDuplicated } from './corporate/div-duplicated'
import { exdateAfterPaydate } from './corporate/exdate-after-paydate'
import { exdateMisplaced } from './corporate/exdate-misplaced'
import { divNotAdjusted } from './corporate/div-not-adjusted'
import { divScale100x } from './corporate/div-scale-100x'
import { divYieldImpossible } from './corporate/div-yield-impossible'
import { divSpecialMisclassified } from './corporate/div-special-misclassified'
import { splitRatioImprobable } from './corporate/split-ratio-improbable'
import { corpActionMissingFromFactor } from './corporate/corp-action-missing-from-factor'
import { marketcapMismatch } from './fundamentals/marketcap-mismatch'
import { peEpsIncompatible } from './fundamentals/pe-eps-incompatible'
import { payoutImpossible } from './fundamentals/payout-impossible'
import { signValidity } from './fundamentals/sign-validity'
import { currencySuspect } from './metadata/currency-suspect'
import { symbolMappingSuspect } from './metadata/symbol-mapping-suspect'
import { dividendFxMismatch } from './metadata/dividend-fx-mismatch'

/**
 * The single-source rule corpus: price/OHLCV, corporate actions, fundamentals and
 * metadata. Multi-source comparison rules live in src/compare/registry.ts.
 *
 * Changing in 2.0 (announced in 1.x, see docs/proposals/v2.0.md, Decisions): this array
 * becomes read-only, typed `readonly` and frozen, so code that mutates it (pushing, removing or
 * replacing entries, or assigning to it) stops working. Nothing changes in 1.x. Rule ids must also match the v1 report schema's rule-id pattern
 * (`RULE_ID_PATTERN` in src/report/schema.ts, SCREAMING_SNAKE_CASE) from 2.0.
 */
export const registry: Rule[] = [
  // price
  splitNotAdjusted,
  returnSpike,
  priceSpikeIntraday,
  priceNonpositive,
  insufficientData,
  ohlcInconsistent,
  volumeNegative,
  zeroVolumeMoved,
  tsDuplicated,
  tsUnordered,
  barMissing,
  barOnWeekend,
  stalePrice,
  currencyScaleSuspect,
  // corporate actions
  divDuplicated,
  exdateAfterPaydate,
  exdateMisplaced,
  divNotAdjusted,
  divScale100x,
  divYieldImpossible,
  divSpecialMisclassified,
  splitRatioImprobable,
  corpActionMissingFromFactor,
  // fundamentals
  marketcapMismatch,
  peEpsIncompatible,
  payoutImpossible,
  signValidity,
  // metadata
  currencySuspect,
  symbolMappingSuspect,
  dividendFxMismatch,
]
