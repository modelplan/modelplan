// SPDX-License-Identifier: MIT
// Generated from provider-descriptors.json. DO NOT EDIT.
import Foundation

public enum ProviderCapabilityStatus: String, Codable, Equatable, Sendable {
    case supported
    case partial
    case unsupported
}

public struct ProviderCapability: Codable, Equatable, Sendable {
    public let `support`: ProviderCapabilityStatus
    public let `limitation`: String
}

public struct ProviderMessage: Codable, Equatable, Sendable {
    public let `en`: String
    public let `zh`: String
}

public struct ProviderDescriptor: Codable, Equatable, Sendable {
    public let `supportedRegions`: [String]
    public let `id`: String
    public let `nameKey`: String
    public let `brandKey`: String
    public let `logoKey`: String
    public let `defaultMakers`: [String]
    public let `aliases`: [String]
    public let `routeIds`: [String]
    public let `consentScopeIds`: [String]
    public let `historySources`: [String]
    public let `capabilities`: [String: ProviderCapability]
}

public struct ProviderRouteSpec: Codable, Equatable, Sendable {
    public let `id`: String
    public let `owner`: String
    public let `adapter`: String
    public let `requiredScopes`: [String]
    public let `configSource`: String
}

public struct ProviderScopeSpec: Codable, Equatable, Sendable {
    public let `requestPolicy`: String
    public let `id`: String
    public let `tool`: String
    public let `class`: String
    public let `route`: String
    public let `defaultCheck`: Bool
    public let `keychain`: Bool
    public let `requires`: String
}

public struct ProviderHistorySourceSpec: Codable, Equatable, Sendable {
    public let `id`: String
    public let `owner`: String
    public let `scope`: String
    public let `inventory`: String
    public let `bindingPolicy`: String
}

public struct ProviderCatalogue: Codable, Equatable, Sendable {
    public let `schemaRevision`: Int
    public let `providers`: [ProviderDescriptor]
    public let `messages`: [String: ProviderMessage]
    public let `routes`: [ProviderRouteSpec]
    public let `consentScopes`: [ProviderScopeSpec]
    public let `historySources`: [ProviderHistorySourceSpec]

    public static let generated: Self = {
        let json = #"""
{
  "schemaRevision": 1,
  "providers": [
    {
      "supportedRegions": [],
      "id": "claude",
      "nameKey": "provider.claude.name",
      "brandKey": "anthropic",
      "logoKey": "claude",
      "defaultMakers": [
        "anthropic"
      ],
      "aliases": [
        "claude-code"
      ],
      "routeIds": [
        "claude.saved_login"
      ],
      "consentScopeIds": [
        "claude.account_usage.saved_login",
        "claude.local_history"
      ],
      "historySources": [
        "claude-code"
      ],
      "capabilities": {
        "accountingMeasure": {
          "support": "partial",
          "limitation": "source-evidence-dependent"
        },
        "balance": {
          "support": "unsupported",
          "limitation": ""
        },
        "endToEndTiming": {
          "support": "partial",
          "limitation": "turn-duration-only"
        },
        "generationSpeed": {
          "support": "partial",
          "limitation": "source-timing-dependent"
        },
        "localHistory": {
          "support": "supported",
          "limitation": ""
        },
        "manualKeyEntry": {
          "support": "unsupported",
          "limitation": ""
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "source-evidence-dependent"
        },
        "overage": {
          "support": "partial",
          "limitation": "plan-dependent"
        },
        "projects": {
          "support": "partial",
          "limitation": "source-evidence-dependent"
        },
        "quotaWindows": {
          "support": "supported",
          "limitation": ""
        },
        "regions": {
          "support": "unsupported",
          "limitation": ""
        },
        "requests": {
          "support": "unsupported",
          "limitation": ""
        },
        "runtime": {
          "support": "unsupported",
          "limitation": ""
        },
        "savedLogin": {
          "support": "supported",
          "limitation": ""
        },
        "sessions": {
          "support": "partial",
          "limitation": "source-evidence-dependent"
        },
        "statusLine": {
          "support": "supported",
          "limitation": ""
        },
        "titles": {
          "support": "partial",
          "limitation": "source-evidence-dependent"
        }
      }
    },
    {
      "supportedRegions": [],
      "id": "codex",
      "nameKey": "provider.codex.name",
      "brandKey": "openai",
      "logoKey": "openai",
      "defaultMakers": [
        "openai"
      ],
      "aliases": [],
      "routeIds": [
        "codex.app_server",
        "codex.oauth",
        "codex.session_logs"
      ],
      "consentScopeIds": [
        "codex.account_usage.saved_login",
        "codex.local_history",
        "codex.runtime_usage"
      ],
      "historySources": [
        "codex"
      ],
      "capabilities": {
        "accountingMeasure": {
          "support": "partial",
          "limitation": "source-evidence-dependent"
        },
        "balance": {
          "support": "partial",
          "limitation": "plan-dependent"
        },
        "endToEndTiming": {
          "support": "partial",
          "limitation": "turn-duration-only"
        },
        "generationSpeed": {
          "support": "partial",
          "limitation": "source-timing-dependent"
        },
        "localHistory": {
          "support": "supported",
          "limitation": ""
        },
        "manualKeyEntry": {
          "support": "unsupported",
          "limitation": ""
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "source-evidence-dependent"
        },
        "overage": {
          "support": "unsupported",
          "limitation": ""
        },
        "projects": {
          "support": "partial",
          "limitation": "source-evidence-dependent"
        },
        "quotaWindows": {
          "support": "supported",
          "limitation": ""
        },
        "regions": {
          "support": "unsupported",
          "limitation": ""
        },
        "requests": {
          "support": "unsupported",
          "limitation": ""
        },
        "runtime": {
          "support": "supported",
          "limitation": ""
        },
        "savedLogin": {
          "support": "supported",
          "limitation": ""
        },
        "sessions": {
          "support": "partial",
          "limitation": "source-evidence-dependent"
        },
        "statusLine": {
          "support": "unsupported",
          "limitation": ""
        },
        "titles": {
          "support": "partial",
          "limitation": "source-evidence-dependent"
        }
      }
    },
    {
      "supportedRegions": [],
      "id": "cursor",
      "nameKey": "provider.cursor.name",
      "brandKey": "cursor",
      "logoKey": "cursor",
      "defaultMakers": [],
      "aliases": [],
      "routeIds": [
        "cursor.saved_login"
      ],
      "consentScopeIds": [
        "cursor.account_usage.saved_login",
        "cursor.local_history"
      ],
      "historySources": [
        "cursor"
      ],
      "capabilities": {
        "accountingMeasure": {
          "support": "partial",
          "limitation": "count-adapter-only"
        },
        "balance": {
          "support": "unsupported",
          "limitation": ""
        },
        "endToEndTiming": {
          "support": "unsupported",
          "limitation": ""
        },
        "generationSpeed": {
          "support": "unsupported",
          "limitation": ""
        },
        "localHistory": {
          "support": "supported",
          "limitation": ""
        },
        "manualKeyEntry": {
          "support": "unsupported",
          "limitation": ""
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "count-adapter-only"
        },
        "overage": {
          "support": "partial",
          "limitation": "plan-dependent"
        },
        "projects": {
          "support": "unsupported",
          "limitation": ""
        },
        "quotaWindows": {
          "support": "supported",
          "limitation": ""
        },
        "regions": {
          "support": "unsupported",
          "limitation": ""
        },
        "requests": {
          "support": "partial",
          "limitation": "plan-dependent"
        },
        "runtime": {
          "support": "unsupported",
          "limitation": ""
        },
        "savedLogin": {
          "support": "supported",
          "limitation": ""
        },
        "sessions": {
          "support": "unsupported",
          "limitation": ""
        },
        "statusLine": {
          "support": "unsupported",
          "limitation": ""
        },
        "titles": {
          "support": "unsupported",
          "limitation": ""
        }
      }
    },
    {
      "supportedRegions": [],
      "id": "copilot",
      "nameKey": "provider.copilot.name",
      "brandKey": "copilot",
      "logoKey": "copilot",
      "defaultMakers": [],
      "aliases": [],
      "routeIds": [
        "copilot.runtime"
      ],
      "consentScopeIds": [
        "copilot.local_history",
        "copilot.runtime_usage"
      ],
      "historySources": [
        "copilot"
      ],
      "capabilities": {
        "accountingMeasure": {
          "support": "partial",
          "limitation": "count-adapter-only"
        },
        "balance": {
          "support": "unsupported",
          "limitation": ""
        },
        "endToEndTiming": {
          "support": "unsupported",
          "limitation": ""
        },
        "generationSpeed": {
          "support": "unsupported",
          "limitation": ""
        },
        "localHistory": {
          "support": "supported",
          "limitation": ""
        },
        "manualKeyEntry": {
          "support": "unsupported",
          "limitation": ""
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "count-adapter-only"
        },
        "overage": {
          "support": "partial",
          "limitation": "plan-dependent"
        },
        "projects": {
          "support": "unsupported",
          "limitation": ""
        },
        "quotaWindows": {
          "support": "supported",
          "limitation": ""
        },
        "regions": {
          "support": "unsupported",
          "limitation": ""
        },
        "requests": {
          "support": "partial",
          "limitation": "plan-dependent"
        },
        "runtime": {
          "support": "supported",
          "limitation": ""
        },
        "savedLogin": {
          "support": "unsupported",
          "limitation": ""
        },
        "sessions": {
          "support": "unsupported",
          "limitation": ""
        },
        "statusLine": {
          "support": "unsupported",
          "limitation": ""
        },
        "titles": {
          "support": "unsupported",
          "limitation": ""
        }
      }
    },
    {
      "supportedRegions": [],
      "id": "gemini",
      "nameKey": "provider.gemini.name",
      "brandKey": "google",
      "logoKey": "gemini",
      "defaultMakers": [
        "google"
      ],
      "aliases": [],
      "routeIds": [
        "gemini.saved_login"
      ],
      "consentScopeIds": [
        "gemini.account_usage.saved_login",
        "gemini.account_usage.token_refresh",
        "gemini.local_history"
      ],
      "historySources": [
        "gemini"
      ],
      "capabilities": {
        "accountingMeasure": {
          "support": "partial",
          "limitation": "count-adapter-only"
        },
        "balance": {
          "support": "partial",
          "limitation": "plan-dependent"
        },
        "endToEndTiming": {
          "support": "unsupported",
          "limitation": ""
        },
        "generationSpeed": {
          "support": "unsupported",
          "limitation": ""
        },
        "localHistory": {
          "support": "supported",
          "limitation": ""
        },
        "manualKeyEntry": {
          "support": "unsupported",
          "limitation": ""
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "count-adapter-only"
        },
        "overage": {
          "support": "unsupported",
          "limitation": ""
        },
        "projects": {
          "support": "unsupported",
          "limitation": ""
        },
        "quotaWindows": {
          "support": "supported",
          "limitation": ""
        },
        "regions": {
          "support": "unsupported",
          "limitation": ""
        },
        "requests": {
          "support": "partial",
          "limitation": "plan-dependent"
        },
        "runtime": {
          "support": "unsupported",
          "limitation": ""
        },
        "savedLogin": {
          "support": "supported",
          "limitation": ""
        },
        "sessions": {
          "support": "unsupported",
          "limitation": ""
        },
        "statusLine": {
          "support": "unsupported",
          "limitation": ""
        },
        "titles": {
          "support": "unsupported",
          "limitation": ""
        }
      }
    },
    {
      "supportedRegions": [],
      "id": "grok",
      "nameKey": "provider.grok.name",
      "brandKey": "xai",
      "logoKey": "grok",
      "defaultMakers": [
        "xai"
      ],
      "aliases": [],
      "routeIds": [
        "grok.saved_login"
      ],
      "consentScopeIds": [
        "grok.account_usage.saved_login",
        "grok.local_history"
      ],
      "historySources": [
        "grok"
      ],
      "capabilities": {
        "accountingMeasure": {
          "support": "partial",
          "limitation": "count-adapter-only"
        },
        "balance": {
          "support": "partial",
          "limitation": "plan-dependent"
        },
        "endToEndTiming": {
          "support": "unsupported",
          "limitation": ""
        },
        "generationSpeed": {
          "support": "unsupported",
          "limitation": ""
        },
        "localHistory": {
          "support": "supported",
          "limitation": ""
        },
        "manualKeyEntry": {
          "support": "unsupported",
          "limitation": ""
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "count-adapter-only"
        },
        "overage": {
          "support": "unsupported",
          "limitation": ""
        },
        "projects": {
          "support": "unsupported",
          "limitation": ""
        },
        "quotaWindows": {
          "support": "partial",
          "limitation": "plan-dependent"
        },
        "regions": {
          "support": "unsupported",
          "limitation": ""
        },
        "requests": {
          "support": "unsupported",
          "limitation": ""
        },
        "runtime": {
          "support": "unsupported",
          "limitation": ""
        },
        "savedLogin": {
          "support": "supported",
          "limitation": ""
        },
        "sessions": {
          "support": "unsupported",
          "limitation": ""
        },
        "statusLine": {
          "support": "unsupported",
          "limitation": ""
        },
        "titles": {
          "support": "unsupported",
          "limitation": ""
        }
      }
    },
    {
      "supportedRegions": [],
      "id": "kimi",
      "nameKey": "provider.kimi.name",
      "brandKey": "kimi",
      "logoKey": "kimi",
      "defaultMakers": [
        "kimi"
      ],
      "aliases": [],
      "routeIds": [
        "kimi.api_key",
        "kimi.saved_login"
      ],
      "consentScopeIds": [
        "kimi.account_usage.api_key",
        "kimi.account_usage.saved_login",
        "kimi.local_history"
      ],
      "historySources": [
        "kimi"
      ],
      "capabilities": {
        "accountingMeasure": {
          "support": "partial",
          "limitation": "count-adapter-only"
        },
        "balance": {
          "support": "unsupported",
          "limitation": ""
        },
        "endToEndTiming": {
          "support": "unsupported",
          "limitation": ""
        },
        "generationSpeed": {
          "support": "unsupported",
          "limitation": ""
        },
        "localHistory": {
          "support": "supported",
          "limitation": ""
        },
        "manualKeyEntry": {
          "support": "unsupported",
          "limitation": ""
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "count-adapter-only"
        },
        "overage": {
          "support": "unsupported",
          "limitation": ""
        },
        "projects": {
          "support": "unsupported",
          "limitation": ""
        },
        "quotaWindows": {
          "support": "supported",
          "limitation": ""
        },
        "regions": {
          "support": "unsupported",
          "limitation": ""
        },
        "requests": {
          "support": "unsupported",
          "limitation": ""
        },
        "runtime": {
          "support": "unsupported",
          "limitation": ""
        },
        "savedLogin": {
          "support": "supported",
          "limitation": ""
        },
        "sessions": {
          "support": "unsupported",
          "limitation": ""
        },
        "statusLine": {
          "support": "unsupported",
          "limitation": ""
        },
        "titles": {
          "support": "unsupported",
          "limitation": ""
        }
      }
    },
    {
      "supportedRegions": [
        "china",
        "global"
      ],
      "id": "zai",
      "nameKey": "provider.zai.name",
      "brandKey": "zhipuai",
      "logoKey": "zai-white",
      "defaultMakers": [
        "zhipuai"
      ],
      "aliases": [
        "glm",
        "zcode"
      ],
      "routeIds": [
        "zai.claude_code_settings_key",
        "zai.env_key",
        "zai.manual_key",
        "zcode.provider_file_key",
        "zcode.signin"
      ],
      "consentScopeIds": [
        "zai.account_usage.api_key",
        "zai.account_usage.saved_login",
        "zai.local_history"
      ],
      "historySources": [
        "zcode"
      ],
      "capabilities": {
        "accountingMeasure": {
          "support": "partial",
          "limitation": "source-evidence-dependent"
        },
        "balance": {
          "support": "unsupported",
          "limitation": ""
        },
        "endToEndTiming": {
          "support": "partial",
          "limitation": "source-timing-dependent"
        },
        "generationSpeed": {
          "support": "partial",
          "limitation": "source-timing-dependent"
        },
        "localHistory": {
          "support": "supported",
          "limitation": ""
        },
        "manualKeyEntry": {
          "support": "supported",
          "limitation": ""
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "source-evidence-dependent"
        },
        "overage": {
          "support": "unsupported",
          "limitation": ""
        },
        "projects": {
          "support": "partial",
          "limitation": "source-evidence-dependent"
        },
        "quotaWindows": {
          "support": "supported",
          "limitation": ""
        },
        "regions": {
          "support": "supported",
          "limitation": ""
        },
        "requests": {
          "support": "unsupported",
          "limitation": ""
        },
        "runtime": {
          "support": "unsupported",
          "limitation": ""
        },
        "savedLogin": {
          "support": "supported",
          "limitation": ""
        },
        "sessions": {
          "support": "partial",
          "limitation": "source-evidence-dependent"
        },
        "statusLine": {
          "support": "unsupported",
          "limitation": ""
        },
        "titles": {
          "support": "partial",
          "limitation": "source-evidence-dependent"
        }
      }
    },
    {
      "supportedRegions": [],
      "id": "qwen",
      "nameKey": "provider.qwen.name",
      "brandKey": "alibaba",
      "logoKey": "qwen",
      "defaultMakers": [
        "alibaba"
      ],
      "aliases": [],
      "routeIds": [],
      "consentScopeIds": [
        "qwen.local_history"
      ],
      "historySources": [
        "qwen"
      ],
      "capabilities": {
        "accountingMeasure": {
          "support": "partial",
          "limitation": "count-adapter-only"
        },
        "balance": {
          "support": "unsupported",
          "limitation": ""
        },
        "endToEndTiming": {
          "support": "unsupported",
          "limitation": ""
        },
        "generationSpeed": {
          "support": "unsupported",
          "limitation": ""
        },
        "localHistory": {
          "support": "supported",
          "limitation": ""
        },
        "manualKeyEntry": {
          "support": "unsupported",
          "limitation": ""
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "count-adapter-only"
        },
        "overage": {
          "support": "unsupported",
          "limitation": ""
        },
        "projects": {
          "support": "unsupported",
          "limitation": ""
        },
        "quotaWindows": {
          "support": "unsupported",
          "limitation": ""
        },
        "regions": {
          "support": "unsupported",
          "limitation": ""
        },
        "requests": {
          "support": "unsupported",
          "limitation": ""
        },
        "runtime": {
          "support": "unsupported",
          "limitation": ""
        },
        "savedLogin": {
          "support": "unsupported",
          "limitation": ""
        },
        "sessions": {
          "support": "unsupported",
          "limitation": ""
        },
        "statusLine": {
          "support": "unsupported",
          "limitation": ""
        },
        "titles": {
          "support": "unsupported",
          "limitation": ""
        }
      }
    },
    {
      "supportedRegions": [],
      "id": "opencodego",
      "nameKey": "provider.opencodego.name",
      "brandKey": "opencode",
      "logoKey": "opencode",
      "defaultMakers": [],
      "aliases": [
        "opencode"
      ],
      "routeIds": [
        "opencodego.api_key",
        "opencodego.opencode_store"
      ],
      "consentScopeIds": [
        "opencode.local_history",
        "opencodego.account_usage.api_key",
        "opencodego.account_usage.opencode_store",
        "opencodego.local_history"
      ],
      "historySources": [
        "opencode"
      ],
      "capabilities": {
        "accountingMeasure": {
          "support": "partial",
          "limitation": "source-evidence-dependent"
        },
        "balance": {
          "support": "unsupported",
          "limitation": ""
        },
        "endToEndTiming": {
          "support": "unsupported",
          "limitation": "no-recorded-timing"
        },
        "generationSpeed": {
          "support": "unsupported",
          "limitation": "no-recorded-timing"
        },
        "localHistory": {
          "support": "supported",
          "limitation": ""
        },
        "manualKeyEntry": {
          "support": "supported",
          "limitation": ""
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "source-evidence-dependent"
        },
        "overage": {
          "support": "unsupported",
          "limitation": ""
        },
        "projects": {
          "support": "partial",
          "limitation": "source-evidence-dependent"
        },
        "quotaWindows": {
          "support": "supported",
          "limitation": ""
        },
        "regions": {
          "support": "unsupported",
          "limitation": ""
        },
        "requests": {
          "support": "unsupported",
          "limitation": ""
        },
        "runtime": {
          "support": "unsupported",
          "limitation": ""
        },
        "savedLogin": {
          "support": "supported",
          "limitation": ""
        },
        "sessions": {
          "support": "partial",
          "limitation": "source-evidence-dependent"
        },
        "statusLine": {
          "support": "unsupported",
          "limitation": ""
        },
        "titles": {
          "support": "partial",
          "limitation": "source-evidence-dependent"
        }
      }
    },
    {
      "supportedRegions": [],
      "id": "kiro",
      "nameKey": "provider.kiro.name",
      "brandKey": "",
      "logoKey": "kiro",
      "defaultMakers": [],
      "aliases": [],
      "routeIds": [
        "kiro.runtime"
      ],
      "consentScopeIds": [
        "kiro.runtime_usage"
      ],
      "historySources": [],
      "capabilities": {
        "accountingMeasure": {
          "support": "unsupported",
          "limitation": ""
        },
        "balance": {
          "support": "unsupported",
          "limitation": ""
        },
        "endToEndTiming": {
          "support": "unsupported",
          "limitation": ""
        },
        "generationSpeed": {
          "support": "unsupported",
          "limitation": ""
        },
        "localHistory": {
          "support": "unsupported",
          "limitation": ""
        },
        "manualKeyEntry": {
          "support": "unsupported",
          "limitation": ""
        },
        "modelUsage": {
          "support": "unsupported",
          "limitation": ""
        },
        "overage": {
          "support": "partial",
          "limitation": "plan-dependent"
        },
        "projects": {
          "support": "unsupported",
          "limitation": ""
        },
        "quotaWindows": {
          "support": "supported",
          "limitation": ""
        },
        "regions": {
          "support": "unsupported",
          "limitation": ""
        },
        "requests": {
          "support": "partial",
          "limitation": "plan-dependent"
        },
        "runtime": {
          "support": "supported",
          "limitation": ""
        },
        "savedLogin": {
          "support": "unsupported",
          "limitation": ""
        },
        "sessions": {
          "support": "unsupported",
          "limitation": ""
        },
        "statusLine": {
          "support": "unsupported",
          "limitation": ""
        },
        "titles": {
          "support": "unsupported",
          "limitation": ""
        }
      }
    },
    {
      "supportedRegions": [],
      "id": "amp",
      "nameKey": "provider.amp.name",
      "brandKey": "",
      "logoKey": "amp",
      "defaultMakers": [],
      "aliases": [],
      "routeIds": [],
      "consentScopeIds": [
        "amp.local_history"
      ],
      "historySources": [
        "amp"
      ],
      "capabilities": {
        "accountingMeasure": {
          "support": "partial",
          "limitation": "count-adapter-only"
        },
        "balance": {
          "support": "unsupported",
          "limitation": ""
        },
        "endToEndTiming": {
          "support": "unsupported",
          "limitation": ""
        },
        "generationSpeed": {
          "support": "unsupported",
          "limitation": ""
        },
        "localHistory": {
          "support": "supported",
          "limitation": ""
        },
        "manualKeyEntry": {
          "support": "unsupported",
          "limitation": ""
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "count-adapter-only"
        },
        "overage": {
          "support": "unsupported",
          "limitation": ""
        },
        "projects": {
          "support": "unsupported",
          "limitation": ""
        },
        "quotaWindows": {
          "support": "unsupported",
          "limitation": ""
        },
        "regions": {
          "support": "unsupported",
          "limitation": ""
        },
        "requests": {
          "support": "unsupported",
          "limitation": ""
        },
        "runtime": {
          "support": "unsupported",
          "limitation": ""
        },
        "savedLogin": {
          "support": "unsupported",
          "limitation": ""
        },
        "sessions": {
          "support": "unsupported",
          "limitation": ""
        },
        "statusLine": {
          "support": "unsupported",
          "limitation": ""
        },
        "titles": {
          "support": "unsupported",
          "limitation": ""
        }
      }
    },
    {
      "supportedRegions": [],
      "id": "droid",
      "nameKey": "provider.droid.name",
      "brandKey": "",
      "logoKey": "droid",
      "defaultMakers": [],
      "aliases": [],
      "routeIds": [],
      "consentScopeIds": [
        "droid.local_history"
      ],
      "historySources": [
        "droid"
      ],
      "capabilities": {
        "accountingMeasure": {
          "support": "partial",
          "limitation": "count-adapter-only"
        },
        "balance": {
          "support": "unsupported",
          "limitation": ""
        },
        "endToEndTiming": {
          "support": "unsupported",
          "limitation": ""
        },
        "generationSpeed": {
          "support": "unsupported",
          "limitation": ""
        },
        "localHistory": {
          "support": "supported",
          "limitation": ""
        },
        "manualKeyEntry": {
          "support": "unsupported",
          "limitation": ""
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "count-adapter-only"
        },
        "overage": {
          "support": "unsupported",
          "limitation": ""
        },
        "projects": {
          "support": "unsupported",
          "limitation": ""
        },
        "quotaWindows": {
          "support": "unsupported",
          "limitation": ""
        },
        "regions": {
          "support": "unsupported",
          "limitation": ""
        },
        "requests": {
          "support": "unsupported",
          "limitation": ""
        },
        "runtime": {
          "support": "unsupported",
          "limitation": ""
        },
        "savedLogin": {
          "support": "unsupported",
          "limitation": ""
        },
        "sessions": {
          "support": "unsupported",
          "limitation": ""
        },
        "statusLine": {
          "support": "unsupported",
          "limitation": ""
        },
        "titles": {
          "support": "unsupported",
          "limitation": ""
        }
      }
    },
    {
      "supportedRegions": [],
      "id": "antigravity",
      "nameKey": "provider.antigravity.name",
      "brandKey": "",
      "logoKey": "antigravity",
      "defaultMakers": [],
      "aliases": [],
      "routeIds": [
        "antigravity.agy_cli",
        "antigravity.hub",
        "antigravity.language_server",
        "antigravity.local_history"
      ],
      "consentScopeIds": [
        "antigravity.local_history",
        "antigravity.runtime_usage"
      ],
      "historySources": [
        "antigravity"
      ],
      "capabilities": {
        "accountingMeasure": {
          "support": "partial",
          "limitation": "count-adapter-only"
        },
        "balance": {
          "support": "unsupported",
          "limitation": ""
        },
        "endToEndTiming": {
          "support": "unsupported",
          "limitation": ""
        },
        "generationSpeed": {
          "support": "unsupported",
          "limitation": ""
        },
        "localHistory": {
          "support": "supported",
          "limitation": ""
        },
        "manualKeyEntry": {
          "support": "unsupported",
          "limitation": ""
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "count-adapter-only"
        },
        "overage": {
          "support": "unsupported",
          "limitation": ""
        },
        "projects": {
          "support": "unsupported",
          "limitation": ""
        },
        "quotaWindows": {
          "support": "supported",
          "limitation": ""
        },
        "regions": {
          "support": "unsupported",
          "limitation": ""
        },
        "requests": {
          "support": "unsupported",
          "limitation": ""
        },
        "runtime": {
          "support": "supported",
          "limitation": ""
        },
        "savedLogin": {
          "support": "unsupported",
          "limitation": ""
        },
        "sessions": {
          "support": "unsupported",
          "limitation": ""
        },
        "statusLine": {
          "support": "unsupported",
          "limitation": ""
        },
        "titles": {
          "support": "unsupported",
          "limitation": ""
        }
      }
    },
    {
      "supportedRegions": [],
      "id": "minimax",
      "nameKey": "provider.minimax.name",
      "brandKey": "minimax",
      "logoKey": "minimax",
      "defaultMakers": [
        "minimax"
      ],
      "aliases": [],
      "routeIds": [
        "minimax.api_key"
      ],
      "consentScopeIds": [
        "minimax.account_usage.api_key"
      ],
      "historySources": [],
      "capabilities": {
        "accountingMeasure": {
          "support": "unsupported",
          "limitation": ""
        },
        "balance": {
          "support": "unsupported",
          "limitation": ""
        },
        "endToEndTiming": {
          "support": "unsupported",
          "limitation": ""
        },
        "generationSpeed": {
          "support": "unsupported",
          "limitation": ""
        },
        "localHistory": {
          "support": "unsupported",
          "limitation": ""
        },
        "manualKeyEntry": {
          "support": "unsupported",
          "limitation": ""
        },
        "modelUsage": {
          "support": "unsupported",
          "limitation": ""
        },
        "overage": {
          "support": "unsupported",
          "limitation": ""
        },
        "projects": {
          "support": "unsupported",
          "limitation": ""
        },
        "quotaWindows": {
          "support": "supported",
          "limitation": ""
        },
        "regions": {
          "support": "unsupported",
          "limitation": ""
        },
        "requests": {
          "support": "unsupported",
          "limitation": ""
        },
        "runtime": {
          "support": "unsupported",
          "limitation": ""
        },
        "savedLogin": {
          "support": "unsupported",
          "limitation": ""
        },
        "sessions": {
          "support": "unsupported",
          "limitation": ""
        },
        "statusLine": {
          "support": "unsupported",
          "limitation": ""
        },
        "titles": {
          "support": "unsupported",
          "limitation": ""
        }
      }
    },
    {
      "supportedRegions": [],
      "id": "deepseek",
      "nameKey": "provider.deepseek.name",
      "brandKey": "deepseek",
      "logoKey": "deepseek",
      "defaultMakers": [],
      "aliases": [],
      "routeIds": [
        "deepseek.api_key"
      ],
      "consentScopeIds": [
        "deepseek.account_usage.api_key"
      ],
      "historySources": [],
      "capabilities": {
        "accountingMeasure": {
          "support": "unsupported",
          "limitation": ""
        },
        "balance": {
          "support": "supported",
          "limitation": ""
        },
        "endToEndTiming": {
          "support": "unsupported",
          "limitation": ""
        },
        "generationSpeed": {
          "support": "unsupported",
          "limitation": ""
        },
        "localHistory": {
          "support": "unsupported",
          "limitation": ""
        },
        "manualKeyEntry": {
          "support": "unsupported",
          "limitation": ""
        },
        "modelUsage": {
          "support": "unsupported",
          "limitation": ""
        },
        "overage": {
          "support": "unsupported",
          "limitation": ""
        },
        "projects": {
          "support": "unsupported",
          "limitation": ""
        },
        "quotaWindows": {
          "support": "unsupported",
          "limitation": ""
        },
        "regions": {
          "support": "unsupported",
          "limitation": ""
        },
        "requests": {
          "support": "unsupported",
          "limitation": ""
        },
        "runtime": {
          "support": "unsupported",
          "limitation": ""
        },
        "savedLogin": {
          "support": "unsupported",
          "limitation": ""
        },
        "sessions": {
          "support": "unsupported",
          "limitation": ""
        },
        "statusLine": {
          "support": "unsupported",
          "limitation": ""
        },
        "titles": {
          "support": "unsupported",
          "limitation": ""
        }
      }
    }
  ],
  "messages": {
    "provider.amp.name": {
      "en": "Amp",
      "zh": "Amp"
    },
    "provider.antigravity.name": {
      "en": "Antigravity",
      "zh": "Antigravity"
    },
    "provider.claude.name": {
      "en": "Claude Code",
      "zh": "Claude Code"
    },
    "provider.codex.name": {
      "en": "Codex",
      "zh": "Codex"
    },
    "provider.copilot.name": {
      "en": "GitHub Copilot",
      "zh": "GitHub Copilot"
    },
    "provider.cursor.name": {
      "en": "Cursor",
      "zh": "Cursor"
    },
    "provider.deepseek.name": {
      "en": "DeepSeek API",
      "zh": "DeepSeek API"
    },
    "provider.droid.name": {
      "en": "Droid",
      "zh": "Droid"
    },
    "provider.gemini.name": {
      "en": "Gemini CLI",
      "zh": "Gemini CLI"
    },
    "provider.grok.name": {
      "en": "Grok Build",
      "zh": "Grok Build"
    },
    "provider.kimi.name": {
      "en": "Kimi Code",
      "zh": "Kimi Code"
    },
    "provider.kiro.name": {
      "en": "Kiro",
      "zh": "Kiro"
    },
    "provider.minimax.name": {
      "en": "MiniMax",
      "zh": "MiniMax"
    },
    "provider.opencodego.name": {
      "en": "OpenCode Go",
      "zh": "OpenCode Go"
    },
    "provider.qwen.name": {
      "en": "Qwen",
      "zh": "Qwen"
    },
    "provider.zai.name": {
      "en": "ZCode / GLM",
      "zh": "ZCode / GLM"
    }
  },
  "routes": [
    {
      "id": "antigravity.agy_cli",
      "owner": "antigravity",
      "adapter": "antigravity",
      "requiredScopes": [
        "antigravity.runtime_usage"
      ],
      "configSource": ""
    },
    {
      "id": "antigravity.hub",
      "owner": "antigravity",
      "adapter": "antigravity",
      "requiredScopes": [
        "antigravity.runtime_usage"
      ],
      "configSource": ""
    },
    {
      "id": "antigravity.language_server",
      "owner": "antigravity",
      "adapter": "antigravity",
      "requiredScopes": [
        "antigravity.runtime_usage"
      ],
      "configSource": ""
    },
    {
      "id": "antigravity.local_history",
      "owner": "antigravity",
      "adapter": "",
      "requiredScopes": [
        "antigravity.local_history"
      ],
      "configSource": ""
    },
    {
      "id": "claude.saved_login",
      "owner": "claude",
      "adapter": "claude",
      "requiredScopes": [
        "claude.account_usage.saved_login"
      ],
      "configSource": ""
    },
    {
      "id": "codex.app_server",
      "owner": "codex",
      "adapter": "",
      "requiredScopes": [
        "codex.runtime_usage"
      ],
      "configSource": ""
    },
    {
      "id": "codex.oauth",
      "owner": "codex",
      "adapter": "",
      "requiredScopes": [
        "codex.runtime_usage"
      ],
      "configSource": ""
    },
    {
      "id": "codex.session_logs",
      "owner": "codex",
      "adapter": "",
      "requiredScopes": [
        "codex.local_history"
      ],
      "configSource": ""
    },
    {
      "id": "copilot.runtime",
      "owner": "copilot",
      "adapter": "copilot",
      "requiredScopes": [
        "copilot.runtime_usage"
      ],
      "configSource": ""
    },
    {
      "id": "cursor.saved_login",
      "owner": "cursor",
      "adapter": "",
      "requiredScopes": [
        "cursor.account_usage.saved_login"
      ],
      "configSource": ""
    },
    {
      "id": "deepseek.api_key",
      "owner": "deepseek",
      "adapter": "",
      "requiredScopes": [
        "deepseek.account_usage.api_key"
      ],
      "configSource": ""
    },
    {
      "id": "gemini.saved_login",
      "owner": "gemini",
      "adapter": "",
      "requiredScopes": [
        "gemini.account_usage.saved_login"
      ],
      "configSource": ""
    },
    {
      "id": "grok.saved_login",
      "owner": "grok",
      "adapter": "",
      "requiredScopes": [
        "grok.account_usage.saved_login"
      ],
      "configSource": ""
    },
    {
      "id": "kimi.api_key",
      "owner": "kimi",
      "adapter": "",
      "requiredScopes": [
        "kimi.account_usage.api_key"
      ],
      "configSource": ""
    },
    {
      "id": "kimi.saved_login",
      "owner": "kimi",
      "adapter": "",
      "requiredScopes": [
        "kimi.account_usage.saved_login"
      ],
      "configSource": ""
    },
    {
      "id": "kiro.runtime",
      "owner": "kiro",
      "adapter": "kiro",
      "requiredScopes": [
        "kiro.runtime_usage"
      ],
      "configSource": ""
    },
    {
      "id": "minimax.api_key",
      "owner": "minimax",
      "adapter": "",
      "requiredScopes": [
        "minimax.account_usage.api_key"
      ],
      "configSource": ""
    },
    {
      "id": "opencodego.api_key",
      "owner": "opencodego",
      "adapter": "",
      "requiredScopes": [
        "opencodego.account_usage.api_key"
      ],
      "configSource": ""
    },
    {
      "id": "opencodego.opencode_store",
      "owner": "opencodego",
      "adapter": "",
      "requiredScopes": [
        "opencodego.account_usage.opencode_store"
      ],
      "configSource": ""
    },
    {
      "id": "zai.claude_code_settings_key",
      "owner": "zai",
      "adapter": "",
      "requiredScopes": [
        "zai.account_usage.api_key"
      ],
      "configSource": "claude-code"
    },
    {
      "id": "zai.env_key",
      "owner": "zai",
      "adapter": "",
      "requiredScopes": [
        "zai.account_usage.api_key"
      ],
      "configSource": "env"
    },
    {
      "id": "zai.manual_key",
      "owner": "zai",
      "adapter": "",
      "requiredScopes": [
        "zai.account_usage.api_key"
      ],
      "configSource": "manual"
    },
    {
      "id": "zcode.provider_file_key",
      "owner": "zai",
      "adapter": "",
      "requiredScopes": [
        "zai.account_usage.api_key"
      ],
      "configSource": "zcode"
    },
    {
      "id": "zcode.signin",
      "owner": "zai",
      "adapter": "",
      "requiredScopes": [
        "zai.account_usage.saved_login"
      ],
      "configSource": "zcode-login"
    }
  ],
  "consentScopes": [
    {
      "requestPolicy": "not-declared",
      "id": "amp.local_history",
      "tool": "amp",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "not-declared",
      "id": "antigravity.local_history",
      "tool": "antigravity",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "not-declared",
      "id": "antigravity.runtime_usage",
      "tool": "antigravity",
      "class": "runtime",
      "route": "runtime_rpc",
      "defaultCheck": true,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "accepted",
      "id": "claude.account_usage.saved_login",
      "tool": "claude",
      "class": "credential",
      "route": "saved_login_api",
      "defaultCheck": true,
      "keychain": true,
      "requires": ""
    },
    {
      "requestPolicy": "not-declared",
      "id": "claude.local_history",
      "tool": "claude",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "accepted",
      "id": "codex.account_usage.saved_login",
      "tool": "codex",
      "class": "credential",
      "route": "saved_login_api",
      "defaultCheck": true,
      "keychain": false,
      "requires": "codex.runtime_usage"
    },
    {
      "requestPolicy": "not-declared",
      "id": "codex.local_history",
      "tool": "codex",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "not-declared",
      "id": "codex.runtime_usage",
      "tool": "codex",
      "class": "runtime",
      "route": "runtime_rpc",
      "defaultCheck": true,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "not-declared",
      "id": "copilot.local_history",
      "tool": "copilot",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "not-declared",
      "id": "copilot.runtime_usage",
      "tool": "copilot",
      "class": "runtime",
      "route": "runtime_rpc",
      "defaultCheck": true,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "accepted",
      "id": "cursor.account_usage.saved_login",
      "tool": "cursor",
      "class": "credential",
      "route": "saved_login_api",
      "defaultCheck": false,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "accepted",
      "id": "cursor.local_history",
      "tool": "cursor",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "accepted",
      "id": "deepseek.account_usage.api_key",
      "tool": "deepseek",
      "class": "explicit-key",
      "route": "api_key_api",
      "defaultCheck": false,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "not-declared",
      "id": "droid.local_history",
      "tool": "droid",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "accepted",
      "id": "gemini.account_usage.saved_login",
      "tool": "gemini",
      "class": "credential",
      "route": "saved_login_api",
      "defaultCheck": false,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "accepted",
      "id": "gemini.account_usage.token_refresh",
      "tool": "gemini",
      "class": "credential",
      "route": "saved_login_api",
      "defaultCheck": false,
      "keychain": false,
      "requires": "gemini.account_usage.saved_login"
    },
    {
      "requestPolicy": "accepted",
      "id": "gemini.local_history",
      "tool": "gemini",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "accepted",
      "id": "grok.account_usage.saved_login",
      "tool": "grok",
      "class": "credential",
      "route": "saved_login_api",
      "defaultCheck": false,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "not-declared",
      "id": "grok.local_history",
      "tool": "grok",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "accepted",
      "id": "kimi.account_usage.api_key",
      "tool": "kimi",
      "class": "explicit-key",
      "route": "api_key_api",
      "defaultCheck": false,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "accepted",
      "id": "kimi.account_usage.saved_login",
      "tool": "kimi",
      "class": "credential",
      "route": "saved_login_api",
      "defaultCheck": false,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "not-declared",
      "id": "kimi.local_history",
      "tool": "kimi",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "not-declared",
      "id": "kiro.runtime_usage",
      "tool": "kiro",
      "class": "runtime",
      "route": "runtime_rpc",
      "defaultCheck": true,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "accepted",
      "id": "minimax.account_usage.api_key",
      "tool": "minimax",
      "class": "explicit-key",
      "route": "api_key_api",
      "defaultCheck": false,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "not-declared",
      "id": "opencode.local_history",
      "tool": "opencode",
      "class": "local",
      "route": "local_log",
      "defaultCheck": false,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "accepted",
      "id": "opencodego.account_usage.api_key",
      "tool": "opencodego",
      "class": "explicit-key",
      "route": "api_key_api",
      "defaultCheck": false,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "accepted",
      "id": "opencodego.account_usage.opencode_store",
      "tool": "opencodego",
      "class": "credential",
      "route": "saved_login_api",
      "defaultCheck": false,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "not-declared",
      "id": "opencodego.local_history",
      "tool": "opencodego",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "not-declared",
      "id": "qwen.local_history",
      "tool": "qwen",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "accepted",
      "id": "zai.account_usage.api_key",
      "tool": "zai",
      "class": "explicit-key",
      "route": "api_key_api",
      "defaultCheck": true,
      "keychain": false,
      "requires": ""
    },
    {
      "requestPolicy": "accepted",
      "id": "zai.account_usage.saved_login",
      "tool": "zai",
      "class": "credential",
      "route": "saved_login_api",
      "defaultCheck": false,
      "keychain": true,
      "requires": ""
    },
    {
      "requestPolicy": "not-declared",
      "id": "zai.local_history",
      "tool": "zai",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "keychain": false,
      "requires": ""
    }
  ],
  "historySources": [
    {
      "id": "amp",
      "owner": "amp",
      "scope": "amp.local_history",
      "inventory": "count-adapter",
      "bindingPolicy": "none"
    },
    {
      "id": "antigravity",
      "owner": "antigravity",
      "scope": "antigravity.local_history",
      "inventory": "count-adapter",
      "bindingPolicy": "none"
    },
    {
      "id": "claude-code",
      "owner": "claude",
      "scope": "claude.local_history",
      "inventory": "session-ledger",
      "bindingPolicy": "account-at-read"
    },
    {
      "id": "codex",
      "owner": "codex",
      "scope": "codex.local_history",
      "inventory": "session-ledger",
      "bindingPolicy": "account-at-read"
    },
    {
      "id": "copilot",
      "owner": "copilot",
      "scope": "copilot.local_history",
      "inventory": "count-adapter",
      "bindingPolicy": "none"
    },
    {
      "id": "cursor",
      "owner": "cursor",
      "scope": "cursor.local_history",
      "inventory": "count-adapter",
      "bindingPolicy": "none"
    },
    {
      "id": "droid",
      "owner": "droid",
      "scope": "droid.local_history",
      "inventory": "count-adapter",
      "bindingPolicy": "none"
    },
    {
      "id": "gemini",
      "owner": "gemini",
      "scope": "gemini.local_history",
      "inventory": "count-adapter",
      "bindingPolicy": "none"
    },
    {
      "id": "grok",
      "owner": "grok",
      "scope": "grok.local_history",
      "inventory": "count-adapter",
      "bindingPolicy": "none"
    },
    {
      "id": "kimi",
      "owner": "kimi",
      "scope": "kimi.local_history",
      "inventory": "count-adapter",
      "bindingPolicy": "none"
    },
    {
      "id": "opencode",
      "owner": "opencodego",
      "scope": "opencodego.local_history",
      "inventory": "session-ledger",
      "bindingPolicy": "none"
    },
    {
      "id": "qwen",
      "owner": "qwen",
      "scope": "qwen.local_history",
      "inventory": "count-adapter",
      "bindingPolicy": "none"
    },
    {
      "id": "zcode",
      "owner": "zai",
      "scope": "zai.local_history",
      "inventory": "session-ledger",
      "bindingPolicy": "account-at-read"
    }
  ]
}
"""#
        return try! JSONDecoder().decode(Self.self, from: Data(json.utf8))
    }()
}

