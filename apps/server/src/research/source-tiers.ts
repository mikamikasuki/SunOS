/**
 * Known sources graded by code rather than by the model. In a test, the model labelled platform research (Indeed Hiring
 * Lab, 脉脉人才报告) as promotion and missed course sellers; a fixed table settles the common cases. Whether a source is
 * reliable data and whether its publisher gains from readers believing it are separate questions.
 */
export type DataType = '官方统计' | '大样本数据' | '研究' | '亲历者' | '观点' | '转述';

const official = /\b(bls\.gov|newyorkfed\.org|fred\.stlouisfed\.org|census\.gov|stats\.gov\.cn|mohrss\.gov\.cn|moe\.gov\.cn|scs\.gov\.cn|gov\.cn|europa\.eu|oecd\.org|imf\.org|worldbank\.org)\b|国家统计局|劳工统计局|纽约联储|人社部|教育部|国家公务员局/i;
const platformResearch = /\b(hiringlab\.org|economicgraph\.linkedin\.com|joinhandshake\.com|levels\.fyi|glassdoor\.com\/research)\b|Indeed Hiring Lab|LinkedIn Economic Graph|脉脉.{0,4}报告|智联.{0,6}(报告|研究院)|BOSS直聘.{0,6}(报告|研究院)/i;
const research = /\b(arxiv\.org|nber\.org|bmj\.com|nature\.com|science\.org|thelancet\.com|nejm\.org|jamanetwork\.com)\b|随机对照|同行评审/i;
const practitioners = /\b(1point3acres\.com|nowcoder\.com|reddit\.com|teamblind\.com|news\.ycombinator\.com|v2ex\.com)\b|一亩三分地|牛客|Blind|求职复盘/i;
const sellers = /\b(xdf\.cn|365datascience\.com|coursera\.org|udemy\.com|datacamp\.com|springboard\.com|careerfoundry\.com|lagou\.com\/edu)\b|365\s*Data\s*Science|DataCamp|Coursera|Springboard|新东方|留学中介|训练营|bootcamp|培训/i;

export function gradeSource(source: string, modelType: DataType, modelStake: boolean): { dataType: DataType; stake: boolean } {
  if (sellers.test(source)) return { dataType: modelType === '官方统计' ? '转述' : modelType, stake: true };
  if (official.test(source)) return { dataType: '官方统计', stake: false };
  if (research.test(source)) return { dataType: '研究', stake: modelStake };
  if (platformResearch.test(source)) return { dataType: '大样本数据', stake: true };
  if (practitioners.test(source)) return { dataType: '亲历者', stake: false };
  if (/转引|未见原文/.test(source)) return { dataType: '转述', stake: modelStake };
  return { dataType: modelType, stake: modelStake };
}

/**
 * 「Easy to get in」 needs outcome evidence: applicants per posting, reply or interview rates, offer or admission rates,
 * unemployment of recent graduates, or practitioners' application-to-offer records. A share of postings labelled entry
 * level, market size or growth forecasts describe supply only: a large entry-level share can sit beside hundreds of
 * applicants per posting, and job boards' 「entry level」 often asks for two or three years of experience. In a live test
 * a course seller's 「39.3% of data-analyst postings are entry level」 was written into a map as proof the path is
 * easier, while practitioners report the opposite.
 */
const easiness = /容易(进入|入行|找到?|上岸|拿到)|较容易|更容易|好找|门槛(低|不高)|机会(多|很多|较多)|入口(更)?(宽|大|多)|入门(的)?(较)?容易/;
const outcome = /投递|申请人数|人\s*\/\s*岗|每个岗位|回复率|面试率|面试邀请|录取率|录用率|报录比|offer|失业率|上岸率|转正率|拿到.{0,6}(面试|offer)/i;
const supplyOnly = /占比|岗位(中|里).{0,12}(入门|初级)|(为|是|属于)(入门|初级)级?|入门级(岗位)?(占|约|为)|\d+(\.\d+)?\s*%\s*的.{0,10}(入门|初级)|市场规模|增长预测|预计.{0,10}增长|岗位(数量)?增长/;

export function feasibilityWithoutOutcome(text: string): string | null {
  for (const sentence of text.split(/(?<=[。！？\n])/)) {
    if (easiness.test(sentence) && supplyOnly.test(sentence) && !outcome.test(sentence)) return sentence.trim().slice(0, 120);
  }
  return null;
}

/** A source that sells courses, admissions or job-board traffic, by name or domain. */
export const sellsToReaders = (text: string) => sellers.test(text);
