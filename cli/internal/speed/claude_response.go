// SPDX-License-Identifier: MIT
package speed

import (
	"bytes"
	"encoding/json"
)

// claudeResponses tracks linked, requestless response blocks within one transcript.
// Gate a link by message identity, token inputs, and tool-result ownership (ccusage 45ab8193).
// Only opaque identifiers and token counts are retained.
type claudeResponses struct {
	nodes map[string]*claudeResponse
}

type claudeResponse struct {
	key, session, message string
	input, read, write    int64
	tools                 map[string]bool
}

func (c *claudeResponses) request(doc []byte) string {
	if !bytes.Contains(doc, []byte(`"uuid"`)) {
		return ""
	}
	var line struct {
		Type      string `json:"type"`
		UUID      string `json:"uuid"`
		Parent    string `json:"parentUuid"`
		Session   string `json:"sessionId"`
		RequestID string `json:"requestId"`
		Message   struct {
			ID      string `json:"id"`
			Content []struct {
				Type   string `json:"type"`
				ID     string `json:"id"`
				Result string `json:"tool_use_id"`
			} `json:"content"`
			Usage *struct {
				Input int64 `json:"input_tokens"`
				Read  int64 `json:"cache_read_input_tokens"`
				Write int64 `json:"cache_creation_input_tokens"`
			} `json:"usage"`
		} `json:"message"`
	}
	if json.Unmarshal(doc, &line) != nil || line.UUID == "" {
		return ""
	}
	// Links are scoped by session: a copied transcript may reuse a UUID in another session
	// (ccusage 45ab8193 response_chain.rs:107).
	session := usageHash(line.Session)
	id := usageHash(session, line.UUID)
	prior := c.nodes[usageHash(session, line.Parent)]
	var response *claudeResponse
	switch {
	case line.Type == "assistant" && line.RequestID == "" && line.Message.ID != "" && line.Message.Usage != nil:
		message, counts := usageHash(line.Message.ID), line.Message.Usage
		if prior != nil && prior.message == message && prior.input == counts.Input && prior.read == counts.Read && prior.write == counts.Write {
			response = prior
		} else {
			response = &claudeResponse{key: usageHash(session, message, id), session: session, message: message,
				input: counts.Input, read: counts.Read, write: counts.Write}
		}
		for _, block := range line.Message.Content {
			if block.Type == "tool_use" && block.ID != "" {
				if response.tools == nil {
					response.tools = map[string]bool{}
				}
				response.tools[usageHash(block.ID)] = true
			}
		}
		c.remember(id, response)
		return response.key
	case line.Message.Usage != nil:
		// An intervening usage event cannot join two blocks, even if its accounting is rejected.
	case line.Type == "user":
		if prior != nil && len(line.Message.Content) > 0 {
			for _, block := range line.Message.Content {
				if block.Type != "tool_result" || !prior.tools[usageHash(block.Result)] {
					return ""
				}
			}
			response = prior
		}
	default:
		response = prior
	}
	if response != nil {
		c.remember(id, response)
	}
	return ""
}

func (c *claudeResponses) remember(id string, response *claudeResponse) {
	const maxLinkedBlocks = 4096
	if c.nodes == nil || len(c.nodes) >= maxLinkedBlocks {
		c.nodes = make(map[string]*claudeResponse)
	}
	c.nodes[id] = response
}
