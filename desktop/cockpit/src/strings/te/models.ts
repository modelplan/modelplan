// SPDX-License-Identifier: MIT
export const teModelWords = {
  en: {
    noScores: 'No published scores',
    ladder: "Effort ladder", wireframe: "3D effort ladder", costAxis: "Cost →", ability: "Ability ↑",
    speed: "Speed ↗", noSpeed: "No published speed · showing flat view",
    partialSpeed: "Some tiers lack published speed · showing flat view", empty: "No published tiers for models used in this range",
    compareOnly: "Compare only, nothing changes", nowMark: "Now ", vs: "vs ",
    captions: ["coding score", "API $/task", "by time/task"],
    chartName: (kind: string, model: string, shown: string, recommended: string) => kind + ' · ' + model + (shown ? ' · showing ' + shown : '') + (recommended ? ' · recommended ' + recommended : ''),
    current: "Now ", view3D: "3D", ladderLegend: "Ability × relative cost",
    wireframeLegend: "Floor: cost × speed · height: ability", frontier: "Best value",
    compareHint: "Turn to compare", see3D: "Turn to compare · Models again = 3D", seeFlat: "Turn to compare · Models again = flat",
    comparisonBasis: ' · same benchmark task · API price', previewDisplay: 'Try', emptyModelDisplay: 'Model', currentDisplay: 'now',
  },
  'zh-CN': {
    noScores: '没有评分',
    ladder: "档位梯子图", wireframe: "立体档位梯子图", costAxis: "成本 →", ability: "能力 ↑",
    speed: "速度 ↗", noSpeed: "没有已发布的速度，先看平面",
    partialSpeed: "部分档位没有已发布的速度，先看平面", empty: "这个范围内用过的型号没有已发布的档位",
    compareOnly: "只是比较，不改任何设置", nowMark: "当前 ", vs: "比 ",
    captions: ["编程任务得分", "每任务 API 价", "按每任务用时"],
    chartName: (kind: string, model: string, shown: string, recommended: string) => kind + ' · ' + model + (shown ? ' · 显示 ' + shown : '') + (recommended ? ' · 推荐 ' + recommended : ''),
    current: "当前 ", view3D: "立体", ladderLegend: "能力 × 成本（相对）",
    wireframeLegend: "成本 × 速度 = 地板 · 能力 = 高度", frontier: "最划算的边界",
    compareHint: "转旋钮比较", see3D: "转旋钮比较 · 再按「模型」看立体", seeFlat: "转旋钮比较 · 再按「模型」看平面",
    comparisonBasis: ' · 同一基准任务 · API 公开标价', previewDisplay: '预演', emptyModelDisplay: '型号', currentDisplay: '当前',
  },
} as const;
