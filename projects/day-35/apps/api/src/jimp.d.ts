declare module 'jimp-compact' {
  export default class Jimp {
    constructor(input:{data:Buffer,width:number,height:number})
    static read(path:string):Promise<Jimp>
    bitmap:{data:Buffer,width:number,height:number}
    clone():Jimp
    crop(x:number,y:number,w:number,h:number):Jimp
    cover(w:number,h:number):Jimp
    quality(q:number):Jimp
    getBufferAsync(type:string):Promise<Buffer>
  }
}
