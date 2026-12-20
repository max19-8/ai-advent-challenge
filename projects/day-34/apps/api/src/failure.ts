export class Failure extends Error {
  status:number
  constructor(status:number,readonly retryAfter?:number) { super('Request failed'); this.status=status }
}
