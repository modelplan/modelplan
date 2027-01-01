// SPDX-License-Identifier: MIT
// Generated from schema/app-cli/provider-descriptors.json. DO NOT EDIT.
export const providerCatalogue = {
  "schemaRevision": 1,
  "providers": [
    {
      "native": {
        "readerName": "Claude",
        "appName": "Claude",
        "savedLoginSource": {
          "en": "Claude login in the macOS Keychain or .credentials.json in the Claude profile",
          "zh": "macOS 钥匙串中的 Claude 登录，或 Claude 配置目录中的 .credentials.json"
        }
      },
      "sessionDisplay": true,
      "firstRunTitle": true,
      "readDisclosure": {
        "en": "Reads the Claude Code sign-in saved in its credentials file or the Keychain, and its local history.",
        "zh": "读取 Claude Code 保存在凭据文件或钥匙串里的登录，以及本机历史记录。"
      },
      "regions": [
        "oauth"
      ],
      "id": "claude",
      "en": "Claude Code",
      "zh": "Claude Code",
      "brandKey": "claude",
      "logoKey": "claude",
      "defaultMakers": [
        "anthropic"
      ],
      "aliases": [
        "claude-code"
      ],
      "historySources": [
        "claude-code"
      ],
      "countSources": [],
      "consentScopes": [
        "claude.local_history",
        "claude.account_usage.saved_login"
      ],
      "routeIds": [
        "claude.saved_login"
      ],
      "capabilities": {
        "balance": {
          "support": "unsupported"
        },
        "endToEndTiming": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "generationSpeed": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "localHistory": {
          "support": "partial",
          "limitation": "source_specific_fields"
        },
        "manualKey": {
          "support": "unsupported"
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "overage": {
          "support": "unsupported"
        },
        "projects": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "quotaWindows": {
          "support": "supported"
        },
        "regions": {
          "support": "supported"
        },
        "requests": {
          "support": "unsupported"
        },
        "runtime": {
          "support": "unsupported"
        },
        "savedLogin": {
          "support": "supported"
        },
        "sessions": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "statusLine": {
          "support": "partial",
          "limitation": "provider_specific_fields"
        },
        "titles": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        }
      }
    },
    {
      "native": {
        "readerName": "Codex",
        "appName": "Codex",
        "installURL": "https://developers.openai.com/codex/cli",
        "runtimeSource": {
          "en": "Codex local app server (account/rateLimits/read)",
          "zh": "Codex 本机服务的额度接口（account/rateLimits/read）"
        },
        "savedLoginSource": {
          "en": "Quota token in ~/.codex/auth.json",
          "zh": "~/.codex/auth.json 里的额度令牌"
        }
      },
      "sessionDisplay": true,
      "firstRunTitle": true,
      "readDisclosure": {
        "en": "Asks Codex's own app server for usage with the sign-in Codex saved, and reads its local history.",
        "zh": "通过 Codex 自带的后台服务，用它已保存的登录查询用量，并读取本机历史记录。"
      },
      "regions": [],
      "id": "codex",
      "en": "Codex",
      "zh": "Codex",
      "brandKey": "openai",
      "logoKey": "openai",
      "defaultMakers": [
        "openai"
      ],
      "aliases": [],
      "historySources": [
        "codex"
      ],
      "countSources": [],
      "consentScopes": [
        "codex.local_history",
        "codex.runtime_usage",
        "codex.account_usage.saved_login"
      ],
      "routeIds": [
        "codex.app_server",
        "codex.oauth",
        "codex.session_logs"
      ],
      "capabilities": {
        "balance": {
          "support": "unsupported"
        },
        "endToEndTiming": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "generationSpeed": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "localHistory": {
          "support": "partial",
          "limitation": "source_specific_fields"
        },
        "manualKey": {
          "support": "unsupported"
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "overage": {
          "support": "unsupported"
        },
        "projects": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "quotaWindows": {
          "support": "supported"
        },
        "regions": {
          "support": "unsupported"
        },
        "requests": {
          "support": "unsupported"
        },
        "runtime": {
          "support": "supported"
        },
        "savedLogin": {
          "support": "supported"
        },
        "sessions": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "statusLine": {
          "support": "unsupported"
        },
        "titles": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        }
      }
    },
    {
      "native": {
        "readerName": "Cursor",
        "appName": "Cursor"
      },
      "sessionDisplay": true,
      "firstRunTitle": true,
      "readDisclosure": {
        "en": "Reads the sign-in Cursor saved in its local database, and its local history.",
        "zh": "读取 Cursor 本地数据库里保存的登录，以及本机历史记录。"
      },
      "regions": [
        "global"
      ],
      "id": "cursor",
      "en": "Cursor",
      "zh": "Cursor",
      "brandKey": "cursor",
      "logoKey": "cursor",
      "defaultMakers": [],
      "aliases": [],
      "historySources": [],
      "countSources": [
        "cursor"
      ],
      "consentScopes": [
        "cursor.local_history",
        "cursor.account_usage.saved_login"
      ],
      "routeIds": [
        "cursor.saved_login"
      ],
      "capabilities": {
        "balance": {
          "support": "unsupported"
        },
        "endToEndTiming": {
          "support": "unsupported"
        },
        "generationSpeed": {
          "support": "unsupported"
        },
        "localHistory": {
          "support": "partial",
          "limitation": "source_specific_fields"
        },
        "manualKey": {
          "support": "unsupported"
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "overage": {
          "support": "partial",
          "limitation": "provider_specific_fields"
        },
        "projects": {
          "support": "unsupported"
        },
        "quotaWindows": {
          "support": "supported"
        },
        "regions": {
          "support": "supported"
        },
        "requests": {
          "support": "partial",
          "limitation": "provider_specific_fields"
        },
        "runtime": {
          "support": "unsupported"
        },
        "savedLogin": {
          "support": "supported"
        },
        "sessions": {
          "support": "unsupported"
        },
        "statusLine": {
          "support": "unsupported"
        },
        "titles": {
          "support": "unsupported"
        }
      }
    },
    {
      "native": {
        "readerName": "Copilot",
        "helpURL": "https://docs.github.com/copilot",
        "runtimeSource": {
          "en": "GitHub Copilot local quota endpoint (account.getQuota)",
          "zh": "GitHub Copilot 本机服务的额度接口（account.getQuota）"
        }
      },
      "sessionDisplay": true,
      "firstRunTitle": true,
      "regions": [
        "local"
      ],
      "id": "copilot",
      "en": "GitHub Copilot",
      "zh": "GitHub Copilot",
      "brandKey": "copilot",
      "logoKey": "copilot",
      "defaultMakers": [],
      "aliases": [],
      "historySources": [],
      "countSources": [
        "copilot"
      ],
      "consentScopes": [
        "copilot.local_history",
        "copilot.runtime_usage"
      ],
      "routeIds": [
        "copilot.runtime"
      ],
      "capabilities": {
        "balance": {
          "support": "unsupported"
        },
        "endToEndTiming": {
          "support": "unsupported"
        },
        "generationSpeed": {
          "support": "unsupported"
        },
        "localHistory": {
          "support": "partial",
          "limitation": "source_specific_fields"
        },
        "manualKey": {
          "support": "unsupported"
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "overage": {
          "support": "partial",
          "limitation": "provider_specific_fields"
        },
        "projects": {
          "support": "unsupported"
        },
        "quotaWindows": {
          "support": "supported"
        },
        "regions": {
          "support": "supported"
        },
        "requests": {
          "support": "partial",
          "limitation": "provider_specific_fields"
        },
        "runtime": {
          "support": "supported"
        },
        "savedLogin": {
          "support": "unsupported"
        },
        "sessions": {
          "support": "unsupported"
        },
        "statusLine": {
          "support": "unsupported"
        },
        "titles": {
          "support": "unsupported"
        }
      }
    },
    {
      "native": {
        "readerName": "Gemini",
        "scopeTitle": "Gemini",
        "appName": "Gemini",
        "savedLoginSource": {
          "en": "~/.gemini/oauth_creds.json",
          "zh": "~/.gemini/oauth_creds.json"
        }
      },
      "sessionDisplay": true,
      "firstRunTitle": true,
      "regions": [
        "oauth"
      ],
      "id": "gemini",
      "en": "Gemini CLI",
      "zh": "Gemini CLI",
      "brandKey": "",
      "logoKey": "gemini",
      "defaultMakers": [
        "google"
      ],
      "aliases": [],
      "historySources": [],
      "countSources": [
        "gemini"
      ],
      "consentScopes": [
        "gemini.local_history",
        "gemini.account_usage.saved_login",
        "gemini.account_usage.token_refresh"
      ],
      "routeIds": [
        "gemini.saved_login"
      ],
      "capabilities": {
        "balance": {
          "support": "unsupported"
        },
        "endToEndTiming": {
          "support": "unsupported"
        },
        "generationSpeed": {
          "support": "unsupported"
        },
        "localHistory": {
          "support": "partial",
          "limitation": "source_specific_fields"
        },
        "manualKey": {
          "support": "unsupported"
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "overage": {
          "support": "unsupported"
        },
        "projects": {
          "support": "unsupported"
        },
        "quotaWindows": {
          "support": "supported"
        },
        "regions": {
          "support": "supported"
        },
        "requests": {
          "support": "unsupported"
        },
        "runtime": {
          "support": "unsupported"
        },
        "savedLogin": {
          "support": "supported"
        },
        "sessions": {
          "support": "unsupported"
        },
        "statusLine": {
          "support": "unsupported"
        },
        "titles": {
          "support": "unsupported"
        }
      }
    },
    {
      "native": {
        "readerName": "Grok",
        "subscriptionTitle": "Grok",
        "appName": "Grok"
      },
      "sessionDisplay": true,
      "firstRunTitle": true,
      "readDisclosure": {
        "en": "Reads the sign-in Grok saved in ~/.grok, and its local history.",
        "zh": "读取 Grok 保存在本机的登录，以及本机历史记录。"
      },
      "regions": [
        "oauth"
      ],
      "id": "grok",
      "en": "Grok Build",
      "zh": "Grok Build",
      "brandKey": "",
      "logoKey": "grok",
      "defaultMakers": [
        "xai"
      ],
      "aliases": [],
      "historySources": [],
      "countSources": [
        "grok"
      ],
      "consentScopes": [
        "grok.local_history",
        "grok.account_usage.saved_login"
      ],
      "routeIds": [
        "grok.saved_login"
      ],
      "capabilities": {
        "balance": {
          "support": "unsupported"
        },
        "endToEndTiming": {
          "support": "unsupported"
        },
        "generationSpeed": {
          "support": "unsupported"
        },
        "localHistory": {
          "support": "partial",
          "limitation": "source_specific_fields"
        },
        "manualKey": {
          "support": "unsupported"
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "overage": {
          "support": "unsupported"
        },
        "projects": {
          "support": "unsupported"
        },
        "quotaWindows": {
          "support": "supported"
        },
        "regions": {
          "support": "supported"
        },
        "requests": {
          "support": "unsupported"
        },
        "runtime": {
          "support": "unsupported"
        },
        "savedLogin": {
          "support": "supported"
        },
        "sessions": {
          "support": "unsupported"
        },
        "statusLine": {
          "support": "unsupported"
        },
        "titles": {
          "support": "unsupported"
        }
      }
    },
    {
      "native": {
        "readerName": "Kimi",
        "scopeTitle": "Kimi",
        "subscriptionTitle": "Kimi",
        "appName": "Kimi"
      },
      "sessionDisplay": true,
      "firstRunTitle": true,
      "regions": [
        "china",
        "international"
      ],
      "id": "kimi",
      "en": "Kimi Code",
      "zh": "Kimi Code",
      "brandKey": "kimi",
      "logoKey": "kimi",
      "defaultMakers": [
        "kimi"
      ],
      "aliases": [],
      "historySources": [],
      "countSources": [
        "kimi"
      ],
      "consentScopes": [
        "kimi.local_history",
        "kimi.account_usage.saved_login",
        "kimi.account_usage.api_key"
      ],
      "routeIds": [
        "kimi.api_key",
        "kimi.saved_login"
      ],
      "capabilities": {
        "balance": {
          "support": "unsupported"
        },
        "endToEndTiming": {
          "support": "unsupported"
        },
        "generationSpeed": {
          "support": "unsupported"
        },
        "localHistory": {
          "support": "partial",
          "limitation": "source_specific_fields"
        },
        "manualKey": {
          "support": "partial",
          "limitation": "configured_key_sources"
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "overage": {
          "support": "unsupported"
        },
        "projects": {
          "support": "unsupported"
        },
        "quotaWindows": {
          "support": "supported"
        },
        "regions": {
          "support": "supported"
        },
        "requests": {
          "support": "unsupported"
        },
        "runtime": {
          "support": "unsupported"
        },
        "savedLogin": {
          "support": "supported"
        },
        "sessions": {
          "support": "unsupported"
        },
        "statusLine": {
          "support": "unsupported"
        },
        "titles": {
          "support": "unsupported"
        }
      },
      "keyVariable": "KIMI_CODE_API_KEY"
    },
    {
      "native": {
        "readerName": "Z.ai",
        "scopeTitle": "ZCode",
        "subscriptionTitle": "ZCode",
        "appName": "ZCode",
        "peakSchedule": true,
        "historyPath": "~/.zcode/cli/db/db.sqlite",
        "savedLoginSource": {
          "en": "~/.zcode/v2/ (settings, config and credentials); macOS Keychain if bound",
          "zh": "~/.zcode/v2/（设置、配置与登录文件）；绑定时会用 macOS 钥匙串"
        },
        "missingKey": {
          "en": "No GLM key found, so it is not read yet. Sign in to ZCode, or add a key below.",
          "zh": "没有找到 GLM 密钥，所以暂未读取。请在 ZCode 里登录，或在下面添加密钥。"
        },
        "unsupportedLogin": {
          "en": "Can't read the ZCode sign-in automatically · Paste a Zhipu / Z.ai API key to read the quota",
          "zh": "无法自动读取 ZCode 登录 · 可粘贴智谱 / Z.ai 的 API key 读取额度"
        }
      },
      "sessionDisplay": true,
      "firstRunTitle": true,
      "firstRunDisclosure": {
        "en": "QR-code sign-in found · tick to read this Mac's saved sign-in to look up quota (read-only, nothing uploaded). macOS may ask once for Keychain access; choose “Always Allow”.",
        "zh": "检测到扫码登录 · 勾选后读取本机登录信息查询额度（只读，不上传）。macOS 可能询问一次钥匙串权限，请选“始终允许”。"
      },
      "readDisclosure": {
        "en": "Reads the GLM Coding Plan key you saved in ZCode, and its local history.",
        "zh": "读取你在 ZCode 里保存的 GLM 编程套餐密钥，以及本机历史记录。"
      },
      "regions": [
        "global",
        "bigmodel-cn"
      ],
      "id": "zai",
      "en": "ZCode / GLM",
      "zh": "ZCode / GLM",
      "brandKey": "glm",
      "logoKey": "zai-white",
      "defaultMakers": [
        "zhipuai"
      ],
      "aliases": [
        "glm",
        "zcode"
      ],
      "historySources": [
        "zcode"
      ],
      "countSources": [],
      "consentScopes": [
        "zai.local_history",
        "zai.account_usage.api_key",
        "zai.account_usage.saved_login"
      ],
      "routeIds": [
        "zai.claude_code_settings_key",
        "zai.env_key",
        "zai.manual_key",
        "zcode.provider_file_key",
        "zcode.signin"
      ],
      "capabilities": {
        "balance": {
          "support": "unsupported"
        },
        "endToEndTiming": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "generationSpeed": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "localHistory": {
          "support": "partial",
          "limitation": "source_specific_fields"
        },
        "manualKey": {
          "support": "partial",
          "limitation": "configured_key_sources"
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "overage": {
          "support": "unsupported"
        },
        "projects": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "quotaWindows": {
          "support": "supported"
        },
        "regions": {
          "support": "supported"
        },
        "requests": {
          "support": "unsupported"
        },
        "runtime": {
          "support": "unsupported"
        },
        "savedLogin": {
          "support": "supported"
        },
        "sessions": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "statusLine": {
          "support": "unsupported"
        },
        "titles": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        }
      },
      "keyVariable": "Z_AI_API_KEY"
    },
    {
      "native": {
        "readerName": "Qwen"
      },
      "sessionDisplay": true,
      "firstRunTitle": true,
      "regions": [],
      "id": "qwen",
      "en": "Qwen",
      "zh": "Qwen",
      "brandKey": "",
      "logoKey": "qwen",
      "defaultMakers": [
        "alibaba"
      ],
      "aliases": [],
      "historySources": [],
      "countSources": [
        "qwen"
      ],
      "consentScopes": [
        "qwen.local_history"
      ],
      "routeIds": [],
      "capabilities": {
        "balance": {
          "support": "unsupported"
        },
        "endToEndTiming": {
          "support": "unsupported"
        },
        "generationSpeed": {
          "support": "unsupported"
        },
        "localHistory": {
          "support": "partial",
          "limitation": "source_specific_fields"
        },
        "manualKey": {
          "support": "unsupported"
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "overage": {
          "support": "unsupported"
        },
        "projects": {
          "support": "unsupported"
        },
        "quotaWindows": {
          "support": "unsupported"
        },
        "regions": {
          "support": "unsupported"
        },
        "requests": {
          "support": "unsupported"
        },
        "runtime": {
          "support": "unsupported"
        },
        "savedLogin": {
          "support": "unsupported"
        },
        "sessions": {
          "support": "unsupported"
        },
        "statusLine": {
          "support": "unsupported"
        },
        "titles": {
          "support": "unsupported"
        }
      }
    },
    {
      "native": {
        "readerName": "OpenCode",
        "appName": "OpenCode",
        "missingKey": {
          "en": "No OpenCode Go key found, so it is not read yet. Set OPENCODE_API_KEY, or add a key below.",
          "zh": "没有找到 OpenCode Go 密钥，所以暂未读取。请设置 OPENCODE_API_KEY 环境变量，或在下面添加密钥。"
        }
      },
      "sessionDisplay": true,
      "firstRunTitle": true,
      "displayAliases": {
        "opencode": "OpenCode"
      },
      "readDisclosure": {
        "en": "Reads OpenCode's local history, and OpenCode Go usage with the OpenCode Go API key you set (OPENCODE_API_KEY), or the key OpenCode saved if you allow it.",
        "zh": "读取 OpenCode 的本机历史记录；设置了 OpenCode Go 的接口密钥环境变量，或你允许读取 OpenCode 已保存的密钥时，也读取 OpenCode Go 额度。"
      },
      "regions": [
        "global"
      ],
      "id": "opencodego",
      "en": "OpenCode Go",
      "zh": "OpenCode Go",
      "brandKey": "opencode",
      "logoKey": "opencode",
      "defaultMakers": [],
      "aliases": [
        "opencode"
      ],
      "historySources": [
        "opencode"
      ],
      "countSources": [],
      "consentScopes": [
        "opencode.local_history",
        "opencodego.local_history",
        "opencodego.account_usage.api_key",
        "opencodego.account_usage.opencode_store"
      ],
      "routeIds": [
        "opencodego.api_key",
        "opencodego.opencode_store"
      ],
      "capabilities": {
        "balance": {
          "support": "unsupported"
        },
        "endToEndTiming": {
          "support": "unsupported"
        },
        "generationSpeed": {
          "support": "unsupported"
        },
        "localHistory": {
          "support": "partial",
          "limitation": "source_specific_fields"
        },
        "manualKey": {
          "support": "partial",
          "limitation": "configured_key_sources"
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "overage": {
          "support": "unsupported"
        },
        "projects": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "quotaWindows": {
          "support": "supported"
        },
        "regions": {
          "support": "supported"
        },
        "requests": {
          "support": "unsupported"
        },
        "runtime": {
          "support": "unsupported"
        },
        "savedLogin": {
          "support": "supported"
        },
        "sessions": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "statusLine": {
          "support": "unsupported"
        },
        "titles": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        }
      },
      "keyVariable": "OPENCODE_API_KEY"
    },
    {
      "native": {
        "readerName": "Kiro",
        "installURL": "https://kiro.dev/cli/",
        "helpURL": "https://kiro.dev/docs/cli/",
        "runtimeSource": {
          "en": "Kiro local usage endpoint (_kiro/account/getUsage)",
          "zh": "Kiro 本机服务的用量接口（_kiro/account/getUsage）"
        }
      },
      "sessionDisplay": false,
      "firstRunTitle": true,
      "readDisclosure": {
        "en": "Asks the Kiro CLI for usage with the sign-in Kiro saved. ModelPlan does not read or keep Kiro's credentials.",
        "zh": "调用 Kiro 命令行工具查询用量，沿用它已保存的登录。ModelPlan 不读取也不保存 Kiro 的凭据。"
      },
      "regions": [
        "local"
      ],
      "id": "kiro",
      "en": "Kiro",
      "zh": "Kiro",
      "brandKey": "",
      "logoKey": "kiro",
      "defaultMakers": [],
      "aliases": [],
      "historySources": [],
      "countSources": [],
      "consentScopes": [
        "kiro.runtime_usage"
      ],
      "routeIds": [
        "kiro.runtime"
      ],
      "capabilities": {
        "balance": {
          "support": "unsupported"
        },
        "endToEndTiming": {
          "support": "unsupported"
        },
        "generationSpeed": {
          "support": "unsupported"
        },
        "localHistory": {
          "support": "unsupported"
        },
        "manualKey": {
          "support": "unsupported"
        },
        "modelUsage": {
          "support": "unsupported"
        },
        "overage": {
          "support": "partial",
          "limitation": "provider_specific_fields"
        },
        "projects": {
          "support": "unsupported"
        },
        "quotaWindows": {
          "support": "supported"
        },
        "regions": {
          "support": "supported"
        },
        "requests": {
          "support": "partial",
          "limitation": "provider_specific_fields"
        },
        "runtime": {
          "support": "supported"
        },
        "savedLogin": {
          "support": "unsupported"
        },
        "sessions": {
          "support": "unsupported"
        },
        "statusLine": {
          "support": "unsupported"
        },
        "titles": {
          "support": "unsupported"
        }
      }
    },
    {
      "native": {
        "readerName": "Amp",
        "subscriptionTitle": "amp"
      },
      "sessionDisplay": false,
      "firstRunTitle": true,
      "regions": [],
      "id": "amp",
      "en": "Amp",
      "zh": "Amp",
      "brandKey": "",
      "logoKey": "amp",
      "defaultMakers": [],
      "aliases": [],
      "historySources": [],
      "countSources": [
        "amp"
      ],
      "consentScopes": [
        "amp.local_history"
      ],
      "routeIds": [],
      "capabilities": {
        "balance": {
          "support": "unsupported"
        },
        "endToEndTiming": {
          "support": "unsupported"
        },
        "generationSpeed": {
          "support": "unsupported"
        },
        "localHistory": {
          "support": "partial",
          "limitation": "source_specific_fields"
        },
        "manualKey": {
          "support": "unsupported"
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "overage": {
          "support": "unsupported"
        },
        "projects": {
          "support": "unsupported"
        },
        "quotaWindows": {
          "support": "unsupported"
        },
        "regions": {
          "support": "unsupported"
        },
        "requests": {
          "support": "unsupported"
        },
        "runtime": {
          "support": "unsupported"
        },
        "savedLogin": {
          "support": "unsupported"
        },
        "sessions": {
          "support": "unsupported"
        },
        "statusLine": {
          "support": "unsupported"
        },
        "titles": {
          "support": "unsupported"
        }
      }
    },
    {
      "native": {
        "subscriptionTitle": "droid"
      },
      "sessionDisplay": false,
      "firstRunTitle": true,
      "regions": [],
      "id": "droid",
      "en": "Droid",
      "zh": "Droid",
      "brandKey": "",
      "logoKey": "droid",
      "defaultMakers": [],
      "aliases": [],
      "historySources": [],
      "countSources": [
        "droid"
      ],
      "consentScopes": [
        "droid.local_history"
      ],
      "routeIds": [],
      "capabilities": {
        "balance": {
          "support": "unsupported"
        },
        "endToEndTiming": {
          "support": "unsupported"
        },
        "generationSpeed": {
          "support": "unsupported"
        },
        "localHistory": {
          "support": "partial",
          "limitation": "source_specific_fields"
        },
        "manualKey": {
          "support": "unsupported"
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "overage": {
          "support": "unsupported"
        },
        "projects": {
          "support": "unsupported"
        },
        "quotaWindows": {
          "support": "unsupported"
        },
        "regions": {
          "support": "unsupported"
        },
        "requests": {
          "support": "unsupported"
        },
        "runtime": {
          "support": "unsupported"
        },
        "savedLogin": {
          "support": "unsupported"
        },
        "sessions": {
          "support": "unsupported"
        },
        "statusLine": {
          "support": "unsupported"
        },
        "titles": {
          "support": "unsupported"
        }
      }
    },
    {
      "native": {
        "readerName": "Antigravity",
        "appName": "Antigravity",
        "cliName": "agy CLI",
        "runtimeSource": {
          "en": "Antigravity language server at 127.0.0.1 or the local Antigravity CLI",
          "zh": "Antigravity 本机语言服务（127.0.0.1）或本机 CLI"
        },
        "firstRunRuntimeSource": {
          "en": "Local service or command-line tool",
          "zh": "本机服务或命令行工具"
        }
      },
      "sessionDisplay": false,
      "firstRunTitle": true,
      "regions": [
        "local"
      ],
      "id": "antigravity",
      "en": "Antigravity",
      "zh": "Antigravity",
      "brandKey": "",
      "logoKey": "antigravity",
      "defaultMakers": [],
      "aliases": [],
      "historySources": [],
      "countSources": [
        "antigravity"
      ],
      "consentScopes": [
        "antigravity.runtime_usage",
        "antigravity.local_history"
      ],
      "routeIds": [
        "antigravity.agy_cli",
        "antigravity.hub",
        "antigravity.language_server",
        "antigravity.local_history"
      ],
      "capabilities": {
        "balance": {
          "support": "unsupported"
        },
        "endToEndTiming": {
          "support": "unsupported"
        },
        "generationSpeed": {
          "support": "unsupported"
        },
        "localHistory": {
          "support": "partial",
          "limitation": "source_specific_fields"
        },
        "manualKey": {
          "support": "unsupported"
        },
        "modelUsage": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "overage": {
          "support": "unsupported"
        },
        "projects": {
          "support": "unsupported"
        },
        "quotaWindows": {
          "support": "supported"
        },
        "regions": {
          "support": "supported"
        },
        "requests": {
          "support": "unsupported"
        },
        "runtime": {
          "support": "supported"
        },
        "savedLogin": {
          "support": "unsupported"
        },
        "sessions": {
          "support": "partial",
          "limitation": "recorded_fields_only"
        },
        "statusLine": {
          "support": "unsupported"
        },
        "titles": {
          "support": "unsupported"
        }
      }
    },
    {
      "native": {
        "readerName": "MiniMax"
      },
      "sessionDisplay": false,
      "firstRunTitle": true,
      "regions": [
        "international",
        "china"
      ],
      "id": "minimax",
      "en": "MiniMax",
      "zh": "MiniMax",
      "brandKey": "",
      "logoKey": "minimax",
      "defaultMakers": [
        "minimax"
      ],
      "aliases": [],
      "historySources": [],
      "countSources": [],
      "consentScopes": [
        "minimax.account_usage.api_key"
      ],
      "routeIds": [
        "minimax.api_key"
      ],
      "capabilities": {
        "balance": {
          "support": "unsupported"
        },
        "endToEndTiming": {
          "support": "unsupported"
        },
        "generationSpeed": {
          "support": "unsupported"
        },
        "localHistory": {
          "support": "unsupported"
        },
        "manualKey": {
          "support": "partial",
          "limitation": "configured_key_sources"
        },
        "modelUsage": {
          "support": "unsupported"
        },
        "overage": {
          "support": "unsupported"
        },
        "projects": {
          "support": "unsupported"
        },
        "quotaWindows": {
          "support": "supported"
        },
        "regions": {
          "support": "supported"
        },
        "requests": {
          "support": "unsupported"
        },
        "runtime": {
          "support": "unsupported"
        },
        "savedLogin": {
          "support": "unsupported"
        },
        "sessions": {
          "support": "unsupported"
        },
        "statusLine": {
          "support": "unsupported"
        },
        "titles": {
          "support": "unsupported"
        }
      },
      "keyVariable": "MINIMAX_CODING_API_KEY"
    },
    {
      "native": {
        "subscriptionTitle": "DeepSeek",
        "missingKey": {
          "en": "No DeepSeek API key found, so it is not read yet. Add a key below, or set DEEPSEEK_API_KEY.",
          "zh": "没有找到 DeepSeek API 密钥，所以暂未读取。请在下面添加密钥，或设置 DEEPSEEK_API_KEY 环境变量。"
        }
      },
      "sessionDisplay": false,
      "firstRunTitle": true,
      "regions": [
        "global"
      ],
      "id": "deepseek",
      "en": "DeepSeek API",
      "zh": "DeepSeek API",
      "brandKey": "",
      "logoKey": "deepseek",
      "defaultMakers": [],
      "aliases": [],
      "historySources": [],
      "countSources": [],
      "consentScopes": [
        "deepseek.account_usage.api_key"
      ],
      "routeIds": [
        "deepseek.api_key"
      ],
      "capabilities": {
        "balance": {
          "support": "supported"
        },
        "endToEndTiming": {
          "support": "unsupported"
        },
        "generationSpeed": {
          "support": "unsupported"
        },
        "localHistory": {
          "support": "unsupported"
        },
        "manualKey": {
          "support": "partial",
          "limitation": "configured_key_sources"
        },
        "modelUsage": {
          "support": "unsupported"
        },
        "overage": {
          "support": "unsupported"
        },
        "projects": {
          "support": "unsupported"
        },
        "quotaWindows": {
          "support": "unsupported"
        },
        "regions": {
          "support": "supported"
        },
        "requests": {
          "support": "unsupported"
        },
        "runtime": {
          "support": "unsupported"
        },
        "savedLogin": {
          "support": "unsupported"
        },
        "sessions": {
          "support": "unsupported"
        },
        "statusLine": {
          "support": "unsupported"
        },
        "titles": {
          "support": "unsupported"
        }
      },
      "keyVariable": "DEEPSEEK_API_KEY"
    }
  ],
  "scopes": [
    {
      "id": "opencode.local_history",
      "owner": "opencodego",
      "class": "local",
      "route": "local_log",
      "defaultCheck": false,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "id": "claude.local_history",
      "owner": "claude",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "id": "claude.account_usage.saved_login",
      "owner": "claude",
      "class": "credential",
      "route": "saved_login_api",
      "defaultCheck": true,
      "conditionalKeychain": true,
      "requires": ""
    },
    {
      "id": "codex.local_history",
      "owner": "codex",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "id": "codex.runtime_usage",
      "owner": "codex",
      "class": "runtime",
      "route": "runtime_rpc",
      "defaultCheck": true,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "separateOptIn": true,
      "id": "codex.account_usage.saved_login",
      "owner": "codex",
      "class": "credential",
      "route": "saved_login_api",
      "defaultCheck": true,
      "conditionalKeychain": false,
      "requires": "codex.runtime_usage"
    },
    {
      "id": "cursor.local_history",
      "owner": "cursor",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "id": "cursor.account_usage.saved_login",
      "owner": "cursor",
      "class": "credential",
      "route": "saved_login_api",
      "defaultCheck": false,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "id": "gemini.local_history",
      "owner": "gemini",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "id": "gemini.account_usage.saved_login",
      "owner": "gemini",
      "class": "credential",
      "route": "saved_login_api",
      "defaultCheck": false,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "separateOptIn": true,
      "id": "gemini.account_usage.token_refresh",
      "owner": "gemini",
      "class": "credential",
      "route": "saved_login_api",
      "defaultCheck": false,
      "conditionalKeychain": false,
      "requires": "gemini.account_usage.saved_login"
    },
    {
      "id": "grok.local_history",
      "owner": "grok",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "id": "grok.account_usage.saved_login",
      "owner": "grok",
      "class": "credential",
      "route": "saved_login_api",
      "defaultCheck": false,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "id": "kimi.local_history",
      "owner": "kimi",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "id": "kimi.account_usage.saved_login",
      "owner": "kimi",
      "class": "credential",
      "route": "saved_login_api",
      "defaultCheck": false,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "id": "kimi.account_usage.api_key",
      "owner": "kimi",
      "class": "explicit-key",
      "route": "api_key_api",
      "defaultCheck": false,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "id": "kiro.runtime_usage",
      "owner": "kiro",
      "class": "runtime",
      "route": "runtime_rpc",
      "defaultCheck": true,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "id": "copilot.local_history",
      "owner": "copilot",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "id": "copilot.runtime_usage",
      "owner": "copilot",
      "class": "runtime",
      "route": "runtime_rpc",
      "defaultCheck": true,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "id": "antigravity.runtime_usage",
      "owner": "antigravity",
      "class": "runtime",
      "route": "runtime_rpc",
      "defaultCheck": true,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "independentHistory": true,
      "id": "antigravity.local_history",
      "owner": "antigravity",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "id": "zai.local_history",
      "owner": "zai",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "id": "zai.account_usage.api_key",
      "owner": "zai",
      "class": "explicit-key",
      "route": "api_key_api",
      "defaultCheck": true,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "separateOptIn": true,
      "id": "zai.account_usage.saved_login",
      "owner": "zai",
      "class": "credential",
      "route": "saved_login_api",
      "defaultCheck": false,
      "conditionalKeychain": true,
      "requires": ""
    },
    {
      "id": "opencodego.local_history",
      "owner": "opencodego",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "id": "opencodego.account_usage.api_key",
      "owner": "opencodego",
      "class": "explicit-key",
      "route": "api_key_api",
      "defaultCheck": false,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "separateOptIn": true,
      "externalKeyStore": true,
      "id": "opencodego.account_usage.opencode_store",
      "owner": "opencodego",
      "class": "credential",
      "route": "saved_login_api",
      "defaultCheck": false,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "id": "minimax.account_usage.api_key",
      "owner": "minimax",
      "class": "explicit-key",
      "route": "api_key_api",
      "defaultCheck": false,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "id": "deepseek.account_usage.api_key",
      "owner": "deepseek",
      "class": "explicit-key",
      "route": "api_key_api",
      "defaultCheck": false,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "id": "amp.local_history",
      "owner": "amp",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "id": "droid.local_history",
      "owner": "droid",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "conditionalKeychain": false,
      "requires": ""
    },
    {
      "id": "qwen.local_history",
      "owner": "qwen",
      "class": "local",
      "route": "local_log",
      "defaultCheck": true,
      "conditionalKeychain": false,
      "requires": ""
    }
  ],
  "routes": [
    {
      "id": "zcode.provider_file_key",
      "owner": "zai",
      "adapter": "zai",
      "scope": "zai.account_usage.api_key",
      "configSource": "zcode"
    },
    {
      "id": "zcode.signin",
      "owner": "zai",
      "adapter": "zai",
      "scope": "zai.account_usage.saved_login",
      "configSource": "zcode-login"
    },
    {
      "id": "antigravity.hub",
      "owner": "antigravity",
      "adapter": "antigravity",
      "scope": "antigravity.runtime_usage",
      "configSource": ""
    },
    {
      "id": "antigravity.agy_cli",
      "owner": "antigravity",
      "adapter": "antigravity",
      "scope": "antigravity.runtime_usage",
      "configSource": ""
    },
    {
      "id": "antigravity.language_server",
      "owner": "antigravity",
      "adapter": "antigravity",
      "scope": "antigravity.runtime_usage",
      "configSource": ""
    },
    {
      "id": "codex.oauth",
      "owner": "codex",
      "adapter": "codex",
      "scope": "codex.runtime_usage",
      "configSource": ""
    },
    {
      "id": "codex.app_server",
      "owner": "codex",
      "adapter": "codex",
      "scope": "codex.runtime_usage",
      "configSource": ""
    },
    {
      "id": "codex.session_logs",
      "owner": "codex",
      "adapter": "",
      "scope": "codex.local_history",
      "configSource": ""
    },
    {
      "id": "zai.env_key",
      "owner": "zai",
      "adapter": "zai",
      "scope": "zai.account_usage.api_key",
      "configSource": "env"
    },
    {
      "id": "zai.claude_code_settings_key",
      "owner": "zai",
      "adapter": "zai",
      "scope": "zai.account_usage.api_key",
      "configSource": "claude-code"
    },
    {
      "id": "zai.manual_key",
      "owner": "zai",
      "adapter": "zai",
      "scope": "zai.account_usage.api_key",
      "configSource": "manual"
    },
    {
      "id": "claude.saved_login",
      "owner": "claude",
      "adapter": "claude",
      "scope": "claude.account_usage.saved_login",
      "configSource": ""
    },
    {
      "id": "gemini.saved_login",
      "owner": "gemini",
      "adapter": "gemini",
      "scope": "gemini.account_usage.saved_login",
      "configSource": ""
    },
    {
      "id": "grok.saved_login",
      "owner": "grok",
      "adapter": "grok",
      "scope": "grok.account_usage.saved_login",
      "configSource": ""
    },
    {
      "id": "kimi.saved_login",
      "owner": "kimi",
      "adapter": "kimi",
      "scope": "kimi.account_usage.saved_login",
      "configSource": ""
    },
    {
      "id": "kimi.api_key",
      "owner": "kimi",
      "adapter": "kimi",
      "scope": "kimi.account_usage.api_key",
      "configSource": ""
    },
    {
      "id": "cursor.saved_login",
      "owner": "cursor",
      "adapter": "cursor",
      "scope": "cursor.account_usage.saved_login",
      "configSource": ""
    },
    {
      "id": "minimax.api_key",
      "owner": "minimax",
      "adapter": "minimax",
      "scope": "minimax.account_usage.api_key",
      "configSource": ""
    },
    {
      "id": "deepseek.api_key",
      "owner": "deepseek",
      "adapter": "deepseek",
      "scope": "deepseek.account_usage.api_key",
      "configSource": ""
    },
    {
      "id": "opencodego.api_key",
      "owner": "opencodego",
      "adapter": "opencodego",
      "scope": "opencodego.account_usage.api_key",
      "configSource": ""
    },
    {
      "id": "opencodego.opencode_store",
      "owner": "opencodego",
      "adapter": "opencodego",
      "scope": "opencodego.account_usage.opencode_store",
      "configSource": ""
    },
    {
      "id": "kiro.runtime",
      "owner": "kiro",
      "adapter": "kiro",
      "scope": "kiro.runtime_usage",
      "configSource": ""
    },
    {
      "id": "copilot.runtime",
      "owner": "copilot",
      "adapter": "copilot",
      "scope": "copilot.runtime_usage",
      "configSource": ""
    },
    {
      "id": "antigravity.local_history",
      "owner": "antigravity",
      "adapter": "",
      "scope": "antigravity.local_history",
      "configSource": ""
    }
  ]
} as const;
