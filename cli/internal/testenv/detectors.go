// SPDX-License-Identifier: MIT
package testenv

import (
	"encoding/json"
	"fmt"
)

// JourneyDetectors are the detector fields of a journey's synthetic publication for a tool that the built-in
// catalogue does not list: the installed program of the same name detects it.
func JourneyDetectors(tool string) map[string]json.RawMessage {
	return map[string]json.RawMessage{
		"detectorSchemaVersion": json.RawMessage("1"),
		"detectorRevision":      json.RawMessage("1"),
		"detectors":             json.RawMessage(fmt.Sprintf(`[{"providerId":%[1]q,"displayName":%[1]q,"readerId":"native:%[1]s","preferred":"native","minCli":"0.0.0","beta":true,"detectionStatus":"signals","signals":[{"type":"command","name":%[1]q}]}]`, tool)),
	}
}
