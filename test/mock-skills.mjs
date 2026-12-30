// Stands in for skills.sh: "slow" is limited once, "stuck" always, "none" has no match.
let limited = false;
globalThis.fetch = async (url) => {
  const { host, searchParams } = new URL(url);
  const q = searchParams.get('q');
  if (host === 'api.github.com') return new Response('{"items":[]}');
  if (q === 'stuck' || (q === 'slow' && !limited)) { limited ||= q === 'slow'; return new Response('', { status: 429, headers: { 'retry-after': '1' } }); }
  const id = q === 'none' ? 'o/r/other' : `o/r/${q}`;
  return new Response(JSON.stringify({ skills: [{ id, source: 'o/r', installs: 5 }] }));
};
