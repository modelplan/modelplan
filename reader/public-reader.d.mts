/** Public verifier types. T is the caller's verified digest contract; runtime schema validation remains mandatory. */
export type ReaderCache<T> = {load():Promise<T|null>;save(value:T):Promise<void>};
export declare function encodePublicJSON(value:unknown):Uint8Array;
/** The published bytes of a component: a schemaVersion 2 component's data is record-packed. */
export declare function encodePublicComponent(component:{schemaVersion:number;data:unknown}):Uint8Array;
/** A parsed component body with schemaVersion 2 data unpacked; other bodies are returned unchanged. */
export declare function decodePublicComponent(value:unknown):unknown;
export declare function publicContentHash(bytes:Uint8Array):Promise<string>;
/** Validates one decoded component of a publication against its manifest; throws a publication_* error. Does not check hashes. */
export declare function validateComponent(kind:'plans',value:unknown,manifest:unknown):{
  kind:'plans';schemaVersion:1|2;data:{plans:unknown[];coverage:unknown[];knowledge?:{observations:{workload:{kind:string}}[]}}
};
export declare function validateComponent(kind:string,value:unknown,manifest:unknown):void;
export declare function verifyClientDigest(value:unknown):Promise<void>;
export declare class ClientDataReader<T = unknown> {
  constructor(options:{baseUrl:string;fetcher?:typeof fetch;cache?:ReaderCache<T>});
  readonly baseUrl:URL;
  readonly fetcher:typeof fetch;
  readonly cache?:ReaderCache<T>;
  current:T|null;
  refresh():Promise<{state:'current'|'last-good'|'unavailable';digest:T|null;errorCode:string|null}>;
}
/** `indexMetrics.outputThroughputV3` of the models component: an end-to-end mean over a five-day window, including the
 *  time to first token and reasoning tokens. Not the median of `outputThroughput`: never share a label or a history. */
export type OutputThroughputV3Record = {
  channel:'api';source:'artificial-analysis';unit:'output_tokens_per_second';claim:false;configurationId:string;
  value:number|null;status:'available'|'missing'|'invalid';field:'performance_v3.mean_output_tokens_per_second';
  statistic:'source-reported-end-to-end-mean';windowDays:5;observedAt:string;firstObservedAt:string;sourceSnapshotHash:string;
};
export type OutputThroughputV3 = {
  value:number|null;unit:'output_tokens_per_second';channel:'api';observedAt:string;firstObservedAt:string;
  source:string|null;sourceUrl:string|null;sourceSnapshotId:string|null;configurationId:string|null;claim:false;
  statistic:'source-reported-end-to-end-mean';windowDays:5;tokenBasis:'output-including-reasoning';
  sourceField:'performance_v3.mean_output_tokens_per_second';status:'available'|'missing'|'invalid';
  reason:string|null;stale:boolean;history:OutputThroughputV3Record[];
};
