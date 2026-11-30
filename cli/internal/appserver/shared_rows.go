// SPDX-License-Identifier: MIT
package appserver

import (
	"time"

	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func wireRoute(route string) rows.Route {
	switch rows.Route(route) {
	case rows.RouteSavedLoginAPI, rows.RouteRuntimeRPC, rows.RouteLocalLog, rows.RouteAPIKeyAPI, rows.RouteLocalSQLite, rows.RouteStatusLine, rows.RouteBrowserSession, rows.RouteManual:
		return rows.Route(route)
	default:
		return rows.RouteUnknown
	}
}
func routeForSource(source string) rows.Route { return quota.RouteForSource(source) }
func timePointer(at time.Time) *time.Time {
	if at.IsZero() {
		return nil
	}
	return &at
}
func appendReportRows(in *rows.Input, report quota.Report, declaredOnly bool) {
	quota.AppendReportRows(in, report, declaredOnly)
}
