export async function previewResult(evidence, fetcher=globalThis.fetch) {
  const response=await fetcher('/api/hypothesize',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(evidence),signal:AbortSignal.timeout(28000)});
  const payload=await response.json();
  if(response.ok && ['LIVE_HYPOTHESES_ONLY','REPLAY'].includes(payload.mode) && Array.isArray(payload.hypotheses) && Array.isArray(payload.steps)) return {...payload,verified:false};
  if(![429,503].includes(response.status)) return {mode:'UNAVAILABLE',code:payload.code??'REQUEST_FAILED',verified:false};
  const saved=await fetcher('/live-repair-recording.json',{cache:'no-store',signal:AbortSignal.timeout(5000)});
  if(!saved.ok) return {mode:'UNAVAILABLE',code:payload.code??'RECORDING_UNAVAILABLE',verified:false};
  const recording=await saved.json();
  if(recording.source!=='LOCAL_LIVE_SYNTHETIC' || !Array.isArray(recording.repairs) || !recording.repairs.length || recording.repairs.some(r=>r.providerResponse?.status!==200||r.verified!==true||r.taskRecovered!==true)) return {mode:'UNAVAILABLE',code:'RECORDING_INVALID',verified:false};
  return {mode:'REPLAY',code:payload.code??'MODEL_UNAVAILABLE',currentFixtureVerified:false,recording};
}
