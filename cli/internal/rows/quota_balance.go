// SPDX-License-Identifier: MIT
package rows

import (
	"github.com/modelplan/modelplan/cli/internal/catalogue"
	"math"
	"strconv"
	"time"
)

// MoneySign stands in front of an amount: the sign of a currency that has one here, else its code. It is empty for none.
func MoneySign(currency string) string {
	if sign, ok := map[string]string{"USD": "$", "CNY": "¥", "": ""}[currency]; ok {
		return sign
	}
	return currency + " "
}

// Money is a wallet balance as the engine writes it; short is at most five characters for a widget tile and never more
// than there is. The balance must be known.
func Money(c Credits, short bool) string {
	sign, v := MoneySign(c.Currency), *c.Balance
	switch {
	case !short:
		return sign + strconv.FormatFloat(v, 'f', 2, 64)
	case v < 100:
		// Two decimals, cut and not rounded: the tile never shows more than there is.
		return sign + strconv.FormatFloat(math.Floor(v*100+1e-6)/100, 'f', 2, 64)
	case v < 1000:
		return sign + strconv.FormatFloat(math.Floor(v), 'f', 0, 64)
	}
	return sign + strconv.FormatFloat(math.Floor(v/1000), 'f', 0, 64) + "k"
}

// balanceReadAt is when the wallet of a pay-as-you-go account was read: its own time, else the account's.
func balanceReadAt(a Account) *time.Time {
	if a.Kind != AccountKindAPI || a.Credits == nil || a.Credits.Balance == nil || a.Credits.Unit != "money" {
		return nil
	}
	if a.Credits.ObservedAt != nil {
		return a.Credits.ObservedAt
	}
	return a.ObservedAt
}

// quotaBalance writes the wallet of a pay-as-you-go account for one instant of the timeline (#3289), current or kept. The
// time is the clock of zone, with the day in front of it once it is not the day of at.
func quotaBalance(a Account, at time.Time, zone *time.Location) *QuotaBalance {
	c := a.Credits
	if a.Kind != AccountKindAPI || c == nil || c.Balance == nil || c.Unit != "money" || c.DisplayUntil != nil && !at.Before(*c.DisplayUntil) {
		return nil
	}
	amount := Money(*c, false)
	out := &QuotaBalance{Label: Text{EN: "Wallet balance", ZH: "钱包余额"}, Amount: Text{EN: amount, ZH: amount},
		Read: deliveredText(catalogue.Message{Key: "hover.unknownReadTime"})}
	if read := balanceReadAt(a); read != nil {
		local, layout := read.In(zone), "15:04"
		if local.Format(time.DateOnly) != at.In(zone).Format(time.DateOnly) {
			layout = "1/2 15:04"
		}
		out.Read = Text{EN: "last read " + local.Format(layout), ZH: "上次成功 " + local.Format(layout)}
	}
	return out
}
