import { session, type Session } from "electron";

let partition: Session | null = null;

export function tradeSessionPartition(): Session {
  if (partition) return partition;
  partition = session.fromPartition("persist:reliquary-trade");
  partition.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(permission !== "notifications" && permission !== "media");
  });
  partition.setPermissionCheckHandler((_contents, permission) => permission !== "notifications" && permission !== "media");
  return partition;
}
