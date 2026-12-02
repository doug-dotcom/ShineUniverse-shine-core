// Test-only excerpt of Doom's existing card validator, not a runtime dependency.
// Source: doug-dotcom/Shine-Doom-Scroll- 69dd3e77d6c424e4038fd413588da68af00583fa dist/core.js; blob 605072c29f351319058cb1757c6afe86979900de
export const TOPICS = ['wonder','mind','perspective','everyday','quiet'];
export const VISUALS = ['orbit','ocean','leaves','ripple','mountain','sunrise'];
export const HACK_CATEGORIES = Object.freeze({kitchen:'Kitchen & food',home:'Cleaning & laundry',organisation:'Home organisation',diy:'DIY & shed',garden:'Garden',camping:'Camping & outdoors',travel:'Travel & packing',digital:'Phone & digital',admin:'Paperwork & everyday admin',family:'Family & activities'});
// Bounded interim capacity; category paging is the longer-term scaling path.
export const MAX_CARDS = 15000;
export const MAX_DECK_BYTES = 32 * 1024 * 1024;
export const FEED_PAGE_SIZE = 24;
export const HACK_SECTIONS = Object.freeze({
  outdoors:Object.freeze({label:'The Great Outdoors',categories:Object.freeze(['garden','camping'])}),
  family:Object.freeze({label:'Family & Fun',categories:Object.freeze(['family'])}),
  kitchen:Object.freeze({label:'Kitchen Know-how',categories:Object.freeze(['kitchen'])}),
  everyday:Object.freeze({label:'Everyday Life',categories:Object.freeze(['home','organisation','digital','admin','travel'])}),
  diy:Object.freeze({label:'DIY & Shed',categories:Object.freeze(['diy'])})
});
export function hackSectionForCategory(category) { return Object.keys(HACK_SECTIONS).find(key=>HACK_SECTIONS[key].categories.includes(category))??null; }
export const FACT_CATEGORIES = Object.freeze({space:'Space & astronomy',earth:'Earth & weather',oceans:'Oceans & water',animals:'Animals',plants:'Plants & fungi',australia:'Australia',history:'History & archaeology',technology:'Inventions & technology',language:'Language & words'});
export const JOKE_CATEGORIES = Object.freeze({dad:'Dad jokes',clever:'Clever humour','one-liner':'One-liners',aussie:'Aussie humour',everyday:'Everyday observations',animal:'Animal jokes',cheeky:'Cheeky humour'});
export const OUTCOME_LABELS = Object.freeze({worked:'Worked for me',partly:'Partly worked',did_not_work:'Did not work'});
export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const OUTCOMES_KEY='shine-doom-scroll:device-hack-outcomes:v1';
const textWithin=(value,max,min=1)=>typeof value==='string'&&value.length>=min&&value.length<=max;
const stringList=(value,maxItems,maxLength,minItems=0)=>Array.isArray(value)&&value.length>=minItems&&value.length<=maxItems&&value.every(s=>textWithin(s,maxLength));
const validDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
const validId=value=>textWithin(value,100)&&SLUG.test(value);
export function escapeHTML(value) { return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
export function safeSourceUrl(value) {
  if(typeof value !== 'string' || value.length > 2048 || /\s/.test(value)) return null;
  try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password ? u.href : null; } catch { return null; }
}
function validHack(hack) {
  if(!hack||typeof hack!=='object'||Array.isArray(hack))return false;
  if(!textWithin(hack.originalId,100)||typeof hack.category!=='string'||!Object.hasOwn(HACK_CATEGORIES,hack.category)||!textWithin(hack.problem,1000))return false;
  if(!stringList(hack.steps,12,1000,1)||!stringList(hack.materials,20,200)||!stringList(hack.limitations,12,1000,1)||!stringList(hack.tags,20,100))return false;
  if(!textWithin(hack.thinkingPattern,200)||!['quick','setup'].includes(hack.effortBand)||!textWithin(hack.evidenceType,300))return false;
  if(hack.reviewStatus!=='source_reviewed'||hack.testStatus!=='not_tested'||hack.publicationStatus!=='draft'||!validDate(hack.reviewedOn))return false;
  if(hack.caution!==null&&!textWithin(hack.caution,300))return false;
  if(!Array.isArray(hack.sources)||hack.sources.length<1||hack.sources.length>8)return false;
  return hack.sources.every(s=>s&&typeof s==='object'&&!Array.isArray(s)&&textWithin(s.title,300)&&textWithin(s.publisher,300)&&safeSourceUrl(s.url)&&textWithin(s.evidenceType,300)&&validDate(s.reviewedOn));
}
function validFact(fact) {
  if(!fact||typeof fact!=='object'||Array.isArray(fact))return false;
  const nonblank=(value,max)=>textWithin(value,max)&&value.trim().length>0;
  if(typeof fact.category!=='string'||!Object.hasOwn(FACT_CATEGORIES,fact.category)||!stringList(fact.tags,20,100,1)||fact.tags.some(tag=>!tag.trim()))return false;
  if(fact.reviewStatus!=='source_checked'||!validDate(fact.reviewedOn)||!nonblank(fact.verificationNotes,1600))return false;
  if(!Array.isArray(fact.sources)||fact.sources.length<1||fact.sources.length>8)return false;
  return fact.sources.every(s=>s&&typeof s==='object'&&!Array.isArray(s)&&nonblank(s.title,300)&&nonblank(s.publisher,300)&&safeSourceUrl(s.url)&&validDate(s.reviewedOn));
}
function validCollectionQuote(quote,sourceId) {
  if(!quote||typeof quote!=='object'||Array.isArray(quote))return false;
  if(Object.keys(quote).some(key=>!['id','number','category','tags','verified','attributionVerified','status'].includes(key)))return false;
  return typeof quote.id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(quote.id)
    &&sourceId===quote.id&&Number.isSafeInteger(quote.number)&&quote.number>0
    &&textWithin(quote.category,100,0)&&stringList(quote.tags,30,100)&&quote.tags.every(tag=>tag.trim().length>0)
    &&typeof quote.verified==='boolean'&&typeof quote.attributionVerified==='boolean'
    &&textWithin(quote.status,100)&&quote.status.trim().length>0;
}
export function validCard(card) {
  if(!card || typeof card !== 'object' || Array.isArray(card)) return false;
  try { if(new TextEncoder().encode(JSON.stringify(card)).byteLength>16384)return false; } catch { return false; }
  if(!validId(card.id)) return false;
  if(!['knowledge','quote','pause','hack','fact','joke'].includes(card.type) || !TOPICS.includes(card.topic) || !VISUALS.includes(card.visual) || ![1,2].includes(card.minutes)) return false;
  for(const [field,max] of [['title',180],['body',4000],['takeaway',600],['reflection',600],['sourceTitle',300],['sourceNote',1600]]) if(typeof card[field] !== 'string' || card[field].length > max || (!card[field].length && !['reflection','sourceNote'].includes(field))) return false;
  const expected = {knowledge:'original_summary',quote:'verified_quote',pause:'original_prompt',hack:'source_reviewed_hack',fact:'source_checked_fact',joke:'original_humour'};
  const collection=card.type==='quote'&&card.contentBasis==='collection_quote';
  if(!collection&&card.contentBasis !== expected[card.type]) return false;
  if(collection?!validCollectionQuote(card.collectionQuote,card.quintessentialQuoteId):card.collectionQuote!==undefined)return false;
  if(['pause','joke'].includes(card.type)?card.sourceUrl!==null:collection&&card.sourceUrl===null?false:!safeSourceUrl(card.sourceUrl))return false;
  if(card.type==='hack'&&!validHack(card.hack))return false;
  if(card.type==='fact'&&!validFact(card.fact))return false;
  if(card.type==='joke'){
    const j=card.joke;
    if(!j||typeof j!=='object'||Array.isArray(j)||Object.keys(j).some(k=>!['category','audience','reviewStatus'].includes(k))||!Object.hasOwn(JOKE_CATEGORIES,j.category)||j.audience!==(j.category==='cheeky'?'cheeky':'general')||j.reviewStatus!=='editorial_reviewed'||!card.body.trim()||!card.takeaway.trim()||card.body.trim()===card.takeaway.trim()||card.reflection!=='')return false;
  }else if(card.joke!==undefined)return false;
  if(card.type === 'quote') return typeof card.quoteText === 'string' && card.quoteText.length > 0 && card.quoteText.length <= 1000 && typeof card.quoteAuthor === 'string' && card.quoteAuthor.length > 0 && card.quoteAuthor.length <= 200;
  return card.quoteText === null && card.quoteAuthor === null;
}
export function validateDeck(cards) {
  if(!Array.isArray(cards) || cards.length > MAX_CARDS || cards.some(c=>!validCard(c))) throw new Error('Invalid card collection');
  if(new TextEncoder().encode(JSON.stringify(cards)).byteLength>MAX_DECK_BYTES)throw new Error('Card collection is too large');
  if(new Set(cards.map(c=>c.id)).size !== cards.length) throw new Error('Duplicate card identifiers');
  return cards;
}
