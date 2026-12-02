#!/usr/bin/env node
// 채용 채널 URL 1차 점검. Node 18+ 필요.
// 사용: node scripts/check-sources.mjs [sources.md 경로] [상태 JSON 경로]
// sources.md의 모든 URL과 상태 파일 sources.entries의 url을 요청해 결과를 JSON으로 출력한다.
// HTTP만 보는 1차 점검이다. 실패(fail)나 의심(suspect)은 브라우저로 다시 확인한 뒤 판단한다.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcesPath = process.argv[2] || path.join(here, '..', 'references', 'sources.md');
const statePath = process.argv[3];

const md = await readFile(sourcesPath, 'utf8');
const urls = new Set();
for (const m of md.matchAll(/https?:\/\/[^\s`<>|)]+/g)) {
  const u = m[0].replace(/[.,;]+$/, '');
  if (!u.includes('<') && !u.includes('…')) urls.add(u);
}
// 스킴 없는 도메인(예: career.ingeus.co.kr, saeil.mogef.go.kr)도 점검 대상에 넣는다.
for (const m of md.matchAll(/(?<![\w@/.-])((?:[a-z0-9-]+\.)+(?:co\.kr|or\.kr|go\.kr|ac\.kr|re\.kr|com|net|org|kr))(?:\/[^\s`<>|)]*)?/gi)) {
  const full = m[0].replace(/[.,;]+$/, '');
  if (!/^https?:/.test(full) && !/^(?:www\.)?(?:blog\.naver|naver)\./.test(full) && ![...urls].some(u => u.includes(full))) urls.add('https://' + full);
}
if (statePath) {
  try {
    const state = JSON.parse(await readFile(statePath, 'utf8'));
    for (const e of Object.values(state?.sources?.entries || {})) {
      if (e?.url && e.status !== 'removed') urls.add(e.url);
    }
  } catch (err) {
    console.error(`상태 파일을 읽지 못함: ${err.message}`);
  }
}

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36';

// 스킴·www 없는 주소는 https/http, www 유무 조합을 순서대로 시도한다.
async function check(url) {
  const first = await checkOnce(url);
  if (first.result !== 'fail' || first.status) return first;
  const u = new URL(url);
  const variants = [];
  if (!u.host.startsWith('www.')) variants.push(url.replace('//' + u.host, '//www.' + u.host));
  variants.push(url.replace('https://', 'http://'));
  if (!u.host.startsWith('www.')) variants.push(url.replace('https://' + u.host, 'http://www.' + u.host));
  for (const v of variants) {
    const r = await checkOnce(v);
    if (r.result !== 'fail') return { ...r, url, notes: [...r.notes, `대체 주소로 접속됨: ${v}`] };
  }
  return first;
}

async function checkOnce(url) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      headers: { 'User-Agent': UA, 'Accept-Language': 'ko-KR,ko;q=0.9' },
      signal: AbortSignal.timeout(20000),
    });
    const body = await res.text();
    const title = (body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const finalUrl = res.url;
    const strip = h => h.replace(/^www\./, '');
    const movedHost = strip(new URL(finalUrl).host) !== strip(new URL(url).host);
    let result = 'ok';
    const notes = [];
    if (res.status >= 400) result = 'fail';
    else if (body.length < 1500) { result = 'suspect'; notes.push('본문이 매우 짧음(스크립트 렌더링 또는 차단 가능)'); }
    if (/404|not found|페이지를 찾을 수 없|존재하지 않는/i.test(title)) { result = 'fail'; notes.push('제목이 오류 페이지'); }
    if (movedHost) { if (result === 'ok') result = 'suspect'; notes.push(`다른 도메인으로 이동: ${finalUrl}`); }
    return { url, result, status: res.status, title, finalUrl, ms: Date.now() - started, notes };
  } catch (err) {
    return { url, result: 'fail', status: null, error: err.name === 'TimeoutError' ? 'timeout' : err.message, ms: Date.now() - started, notes: [] };
  }
}

const list = [...urls];
const results = [];
for (let i = 0; i < list.length; i += 6) {
  results.push(...(await Promise.all(list.slice(i, i + 6).map(check))));
}
const summary = results.reduce((a, r) => ((a[r.result] = (a[r.result] || 0) + 1), a), {});
console.log(JSON.stringify({ checkedAt: new Date().toISOString(), total: results.length, summary, results }, null, 2));
