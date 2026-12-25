# 生活模块

Switchable kits in 待办 → 生活模块 that turn routines popular on Chinese social media into repeating to-dos, journal records and AI help. Everything that counts, schedules or converts is code; the model only writes text (a first step, extracted deadlines, the daily reflection).

## What each term means, and what SunOS does with it

| Term | What it means online (October 2026) | In SunOS |
|---|---|---|
| 薄肌 | A lean, defined build rather than bulk: 「穿衣显瘦、脱衣有肉」. One of 孙宇晨's three "版本答案" (孙学、薄肌、黄毛), framed as body capital | Pick exercises (俯卧撑、深蹲、平板支撑、引体向上、跳绳、慢跑、搏击…) and days; each becomes a weekly habit with a streak. Checking one off logs a workout in the journal |
| 喝大水 | Carry a 1.5–2 L bottle and replace milk tea and sugary drinks with water | Daily water goal with +250 / +500 buttons in 今天; reaching it ticks the day's habit. Water is stored as the health module's `water_ml` |
| 睡大觉 | Sleep early, sleep 8 hours, no revenge bedtime procrastination; sleep as principal, not cost | Bedtime and hours goal as a daily habit |
| 黄毛理论 | 孙宇晨: 「不装、不等、不解释，直接把事办了」, a mental shield against outside noise. Not about hair color. The podcast pairs it with "Small Ego": correct course when the evidence says so | 黄毛一下 on any to-do: the model returns a 10–15 minute first step due today, what to ignore for now, and what evidence to check after |
| 孙学 | 孙宇晨's "win" method: maximize return on input, judge by results | Already the thinking lens in maps and chat; the 孙学 card now leads every 概览 |
| 户晨风 | A streamer whose 「苹果人 / 安卓人」 labels extended to cars (Tesla), supermarkets (山姆) and degrees. CCTV and other outlets described it as deliberately stoking division, and his accounts were banned in 2025 | Only the harmless part: money saved or spent expressed as iPhones, Teslas, 山姆 trips or milk teas, at editable reference prices. No labels for people |
| 去山姆买菜 | Weekly bulk shopping at Sam's Club, common for meal prep | Weekly to-do with a checklist that resets each week |
| 定投 | Fixed-schedule investing | Weekly or monthly reminder; checking it off records the amount. Read-only: no accounts, no orders |
| 坚持用 AI | Part of the 「孙学 + 薄肌 + 黄毛 + AI」 formula from the 孙宇晨 × 邵艾伦 podcast | Daily habit with concrete examples of using AI on a real problem |
| Deadlines | IELTS, conference submissions (often in AoE), work and study | 日子 view with countdowns; paste a notice and the model copies the dates while code converts AoE, PST and other zones to Beijing time |
| 恋爱纪念日 | Anniversaries and round-number days (100 天、520 天、1000 天) | Days together, next anniversary and next milestone; repeats yearly, Feb 29 handled |
| 减脂计划 | Calorie deficit and protein, steady weekly loss | Weekly weigh-in habit with a target weight; daily targets come from the health profile |

Doctors quoted in the coverage warn against overdoing the trend (for example, people with heart or kidney conditions should follow medical advice on fluid intake). The 喝大水 card repeats that once instead of adding a disclaimer everywhere.

## Sources

- 搜狐：「喝大水、练薄肌热搜刷屏，年轻人迎来极简主义赛博养生」 https://www.sohu.com/a/1085659711_122014422
- 腾讯新闻：「“大水+大睡+薄肌”成健康新理念，医生：切勿用力过猛」 https://news.qq.com/rain/a/20261012A07K4U00
- 孙宇晨 on X, 「孙学，黄毛，薄肌才是版本答案」 https://x.com/sunyuchentron/status/2097637277375820038
- Odaily：「孙宇晨 × 邵艾伦对谈精编」 https://www.odaily.news/zh-CN/post/5213348
- 虎扑：「一文梳理孙宇晨对谈播客：孙学、薄肌理论、黄毛理论」 https://bbs.hupu.com/642930274.html
- 观察者网：「网红户晨风被封禁，央视披露详情」 https://www.guancha.cn/politics/2025_11_05_795874.shtml
- 新浪科技：「网红发明的“苹果人”“安卓人”概念火了」 https://finance.sina.com.cn/tech/discovery/2025-09-14/doc-infqmyri0689924.shtml

Reference prices (CNY) are list prices or typical spend as of 2026-10 and can be changed: iPhone 17 Pro 8999, Model 3 235,500, Model Y 263,500, one 山姆 trip 600, membership 260, milk tea 18, a 5 L bottle of water 10.
