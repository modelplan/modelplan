// SPDX-License-Identifier: MIT
package rows

var summaryKeys = map[Code]SummaryMessageKey{
	CodeOK:             SummaryReady,
	CodeConsentChanged: SummaryConsentChanged,
	CodeReadersOff:     SummaryReadersOff,
	CodeNoConsent:      SummaryNoConsent,
	CodeNoDockRows:     SummaryNoQuota,
}

// SummaryCatalog emits the exact compatibility text, with named slots for the two dynamic summaries.
func SummaryCatalog() map[SummaryMessageKey]Text {
	tools := []Name{{EN: "{tools}", ZH: "{tools}"}}
	step := &NextStep{Text: Text{EN: "{action}", ZH: "{action}"}}
	catalog := map[SummaryMessageKey]Text{
		SummaryReading: readingSummary(tools).Text,
		SummaryAction:  actionSummary(nil, step, tools).Text,
	}
	for code, key := range summaryKeys {
		catalog[key] = summaryTexts[code]
	}
	return catalog
}

// SummaryMessage reuses the summary's own names and next step. A summary supplied by another
// producer keeps its bilingual text if this projection cannot supply its exact arguments.
func SummaryMessage(summary RowsSummary, rows []Row) (key SummaryMessageKey, tools, action *Text) {
	code := summary.Reason.Code
	if key = summaryKeys[code]; key != "" && summary.Text == summaryTexts[code] {
		return key, nil, nil
	}
	if summary.State == SummaryStatePending && code == CodeNotReadYet {
		if names := summaryReadingNames(rows); len(names) > 0 && readingSummary(names).Text == summary.Text {
			label := joinNames(names)
			return SummaryReading, &label, nil
		}
	}
	if summary.State == SummaryStateEmpty {
		if step, names := summaryActionNeeded(rows); step != nil && actionSummary(rows, step, names).Text == summary.Text {
			label := joinNames(names)
			return SummaryAction, &label, &step.Text
		}
	}
	return "", nil, nil
}
