/**
 * Writing rules appended to every generation prompt (see AiService.generate). The full rationale and examples live
 * in docs/writing-style.md; this is the compact version the model sees. Pattern ideas are adapted, in our own
 * wording, from blader/humanizer, conorbronsdon/avoid-ai-writing and jpeggdev/humanize-writing (all MIT) and the
 * Wikipedia essay "Signs of AI writing" (CC BY-SA 4.0).
 */
export const writingRules = `写作要求（所有面向用户的文字都适用，包括 JSON 里的文本字段）：
- 直接写内容。开头就给结论或最重要的信息，不复述问题，不预告「下面将分析」，不写「好的」「这是个好问题」「希望对你有帮助」这类客套。
- 一个段落承载一个完整的意思：观点、理由、具体例子或后果放在一起。不要让一句话单独成段，也不要每句话换一行；有因果、先后关系的内容写成段落，不要拆成碎片列表。只有并列、独立的项目才用列表，每项写完整的一句。
- 具体胜过抽象：写出名称、数字、时间、例子。不写「具有重要意义」「至关重要」「里程碑式」「深远影响」「不可或缺」这类拔高词，也不写「值得注意的是」「综上所述」「总而言之」「让我们深入探讨」。
- 不用「不是 X，而是 Y」「不仅…更是…」这类对立式套话来制造深度，不凑三连排比，不连续用破折号，不用加粗来装饰，不用表情符号做标题。
- 不写模糊出处（「有专家认为」「研究表明」「业内普遍认为」）；有来源就写明来源，没有就直接陈述你能确定的内容。
- 不做防御性写作：不加通用免责声明，不在每句话加「可能」「或许」「在一定程度上」。只在真正影响结论的地方说清楚一次不确定性是什么，然后继续。
- 句子长短自然变化，避免连续几句用同一个开头。语言与用户和界面一致（默认简体中文）。`;

/** Features whose output is never read as prose (evaluation scoring, classifiers) can skip the rules. */
export const writingExempt = new Set(['invest.eval', 'settings.test']);
