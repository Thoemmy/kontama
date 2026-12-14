/**
 * What deleting a stack does, for the delete dialog (DkDangerDialog)
 * @param t i18n
 * @param linkedToGit The stack is linked to a Git repository
 * @returns One line per consequence
 */
export function stackDeleteImpact(t: (key: string) => string, linkedToGit: boolean): string[] {
    return [
        t("stackDeleteContainers"),
        t("stackDeleteFolder"),
        ...(linkedToGit ? [ t("stackDeleteGit") ] : []),
    ];
}
