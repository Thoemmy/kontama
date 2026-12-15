import { BeanModel } from "redbean-node/dist/bean-model";
import { R } from "redbean-node";
import { LooseObject } from "../../common/util-common";

export class Agent extends BeanModel {

    static async getAgentList() : Promise<Record<string, Agent>> {
        let list = await R.findAll("agent") as Agent[];
        let result : Record<string, Agent> = {};
        for (let agent of list) {
            result[agent.endpoint] = agent;
        }
        return result;
    }

    get endpoint() : string {
        let obj = new URL(this.url);
        return obj.host;
    }

    toJSON() : LooseObject {
        return {
            url: this.url,
            username: this.username,
            endpoint: this.endpoint,
            name: this.name,
            kind: this.kind === "agent" ? "agent" : "instance",
            lastSeen: this.last_seen ? new Date(this.last_seen).toISOString() : undefined,
            version: this.version || undefined,
            hostname: this.hostname || undefined,
        };
    }

}

// redbean loads models by their default export (database.ts: autoloadModels)
export default Agent;
