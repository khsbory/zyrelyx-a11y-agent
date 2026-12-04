const reserved=['FIXPROOF_MODEL_API_KEY','FIXPROOF_MODEL_ID','FIXPROOF_DAILY_CALL_LIMIT'];
export default function handler(req,res) {
  res.setHeader('Cache-Control','no-store');
  if(req.method!=='GET') {
    res.setHeader('Allow','GET');
    return res.status(405).json({code:'METHOD_NOT_ALLOWED'});
  }
  // Fail closed even if a variable is mistakenly configured. Never return its value.
  const anyConfigured=reserved.some(name=>Boolean(process.env[name]));
  return res.status(200).json({mode:'MOCK',live:false,environment: anyConfigured?'configured_but_disabled':'unset'});
}
