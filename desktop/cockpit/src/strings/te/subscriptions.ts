// SPDX-License-Identifier: MIT
import { consentWaiting } from '../../../generated/catalogue.js';
// The words of a subscription's state, for the first-run page and the Deck's empty screen.
export const teSubscriptionWords = {
  en: {
    reading: 'Reading', stopped: 'Reading stopped', waiting: consentWaiting('en'), failed: 'Can’t read',
    'signed-out': 'Sign-in expired', signedOut: 'Signed out', 'not-found': 'No local sign-in found', 'not-open': 'Open the tool to read the quota',
    fileUnreadable: 'No permission to read', network: 'Can’t reach the service', changed: 'The provider changed its interface',
    quotaEndpoint: 'Quota endpoints: windows, remaining amounts, reset times',
    signIn: 'The sign-in on this Mac, to ask for the quota. Places: Reading paths and Forget…',
  },
  'zh-CN': {
    reading: '读取中', stopped: '已停止读取', waiting: consentWaiting('zh-CN'), failed: '读不到',
    'signed-out': '登录过期', signedOut: '未登录', 'not-found': '未找到本机登录', 'not-open': '打开工具后读取额度',
    fileUnreadable: '没有读取权限', network: '连不上服务', changed: '接口变了',
    quotaEndpoint: '额度接口：窗口、余量、重置时间',
    signIn: '本机的登录信息，用来查额度；位置见「读取路径与忘记权限…」',
  },
} as const;
