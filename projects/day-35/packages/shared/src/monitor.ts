export type Origin='chat'|'assessment'|'lens'|'observer'
export type Call={
  id:string,turnId:string,step:number,attempt:number,at:number,origin:Origin,model:string,
  ms:number,status:number|null,error:string|null,input:number|null,output:number|null,
  rub:number|null,estimated:boolean,tools:string[]
}
export type Totals={
  calls:number,failures:number,retries:number,knownRub:number,unknownCosts:number,estimatedCosts:number,
  input:number,output:number,unknownTokens:number,avgMs:number,p95Ms:number
}
export type Report=Totals & {
  from:number,to:number,budgetRub:number,todayRub:number,todayUnknownCosts:number,byOrigin:Record<Origin,Totals>,
  tools:Record<string,number>,errors:Record<string,number>,
  expensive:Call[],slow:Call[],series:(Totals & {at:number})[],
  runtime?:{
    success:number,failed:number,hit:number,miss:number,joined:number,limited:number,overload:number,
    budget:number,waiting:number,active:number,wait_ms:number,committed:number
  }
  prometheusUp:boolean|null
}
