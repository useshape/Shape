import type { ChatMessage } from "@/lib/backend/types";

/** Live turns are stored separately. Evicting cold snapshots only costs a history reload. */
export class ChatSnapshots extends Map<string, ChatMessage[]> {
    constructor(private readonly limit: number) {
        super();
    }

    override set(id: string, messages: ChatMessage[]) {
        this.delete(id);
        super.set(id, messages);
        if (this.size > this.limit) this.delete(this.keys().next().value!);
        return this;
    }
}
