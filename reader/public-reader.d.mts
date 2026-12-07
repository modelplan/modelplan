/** Public verifier types. T is the caller's verified digest contract; runtime schema validation remains mandatory. */
export type ReaderCache<T> = {load():Promise<T|null>;save(value:T):Promise<void>};
export declare function encodePublicJSON(value:unknown):Uint8Array;
export declare function publicContentHash(bytes:Uint8Array):Promise<string>;
/** Calendar event uid: the published uid, or id + "@modelplan.ai" when the publication omits it. */
export declare function calendarEventUid(event:{id:string;uid?:string}):string;
/** Expands compact publication shapes (omitted calendar uid, registry catalog.services service-table-v1) to today's logical records; other data is returned unchanged. */
export declare function normalizePublicComponentData(kind:string,data:unknown):unknown;
export declare function validatePublicComponent(kind:string,value:unknown,manifest:unknown):void;
export declare function verifyClientDigest(value:unknown):Promise<void>;
export declare class ClientDataReader<T = unknown> {
  constructor(options:{baseUrl:string;fetcher?:typeof fetch;cache?:ReaderCache<T>});
  readonly baseUrl:URL;
  readonly fetcher:typeof fetch;
  readonly cache?:ReaderCache<T>;
  current:T|null;
  refresh():Promise<{state:'current'|'last-good'|'unavailable';digest:T|null;errorCode:string|null}>;
}
