import { i18n } from "../../i18n";
import { formatBytes, localDateTime } from "../stack/stackDetails";
import type { VolumeBackup } from "./volumes";

/**
 * What deleting a backup does, for the delete dialog
 * @param backup The backup
 * @returns Lines
 */
export function backupDeleteImpact(backup: VolumeBackup): string[] {
    const t = i18n.global.t as (key: string, args?: unknown[]) => string;
    return [ t("backupDeleteFile", [ backup.volume, localDateTime(backup.createdAt), formatBytes(backup.sizeBytes) ]) ];
}
