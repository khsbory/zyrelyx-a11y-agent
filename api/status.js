const modelConfig=['FIXPROOF_MODEL_API_KEY','FIXPROOF_MODEL_ID','FIXPROOF_MODEL_BASE_URL'];
const budgetPrefixes=['FIXPROOF_BUDGET_REDIS','UPSTASH_REDIS_REST','KV_REST_API'];
export default function handler(req,res) {
  res.setHeader('Cache-Control','no-store');
  if(req.method!=='GET') {
    res.setHeader('Allow','GET');
    return res.status(405).json({code:'METHOD_NOT_ALLOWED'});
  }
  // Presence is not proof of a call. The live endpoint validates the real settings.
  const modelConfigured=modelConfig.every(name=>Boolean(process.env[name]?.trim()));
  const sharedBudgetConfigured=budgetPrefixes.some(p=>process.env[`${p}_URL`]&&process.env[`${p}_TOKEN`]);
  const liveConfigured=modelConfigured&&sharedBudgetConfigured;
  return res.status(200).json({mockRepair:true,liveHypothesesConfigured:liveConfigured,sharedBudgetConfigured,liveRepairConfigured:liveConfigured});
}
