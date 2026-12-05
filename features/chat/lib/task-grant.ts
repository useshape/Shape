/** Access the user granted for the current task. It is not written to settings. */

export type TaskGrant = {
    conversationId: string;
    token: number;
    autoRunMode?: string;
    requireEditApproval?: boolean;
    shellAutomation?: boolean;
    computerUse?: boolean;
    browseEnabled?: boolean;
    networkCommands?: string;
};

let grant: TaskGrant | null = null;
let token = 0;

export function policyForScope(scope: string): Omit<TaskGrant, "conversationId" | "token"> {
    switch (scope) {
        case "write":
            return { requireEditApproval: false };
        case "shell":
            return { autoRunMode: "auto", shellAutomation: true };
        case "network":
            return { autoRunMode: "auto", shellAutomation: true, networkCommands: "ask" };
        case "computer":
            return { computerUse: true };
        case "browse":
            return { browseEnabled: true };
        default:
            return { requireEditApproval: false, autoRunMode: "auto", shellAutomation: true };
    }
}

export function grantTaskAccess(conversationId: string, scope: string): TaskGrant {
    token += 1;
    grant = {
        conversationId,
        token,
        ...policyForScope(scope),
    };
    return grant;
}

export function peekTaskGrant(conversationId: string | null): TaskGrant | null {
    if (!conversationId || grant?.conversationId !== conversationId) return null;
    return grant;
}

/** Drop the grant that was already applied to a finished send. A newer grant stays. */
export function clearTaskGrantIfSame(conversationId: string | null, snapshot: TaskGrant | null) {
    if (!snapshot || !conversationId) return;
    if (grant?.conversationId === conversationId && grant.token === snapshot.token) {
        grant = null;
    }
}
