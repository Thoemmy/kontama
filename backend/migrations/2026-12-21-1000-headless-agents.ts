import { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
    // Hosts are either full Kontama instances (reached at their URL with an
    // account) or headless agents that dial home (agent-links.ts). An agent
    // has no account: it proves itself with a secret, stored here as a hash.
    await knex.schema.alterTable("agent", (table) => {
        table.string("kind", 16).notNullable().defaultTo("instance");
        table.string("secret_hash", 128);
        table.datetime("last_seen");
        table.string("version", 64);
        table.string("hostname", 255);
    });

    // One-time join tokens for "Install agent"; only their hash is kept
    await knex.schema.createTable("agent_join_token", (table) => {
        table.increments("id");
        table.string("token_hash", 128).notNullable().unique();
        table.string("endpoint", 64).notNullable();
        table.string("name", 255);
        table.string("created_by", 255);
        table.datetime("created_at").notNullable();
        table.datetime("expires_at").notNullable();
        table.datetime("used_at");
    });
}

export async function down(knex: Knex): Promise<void> {
    await knex.schema.dropTable("agent_join_token");
    await knex.schema.alterTable("agent", (table) => {
        table.dropColumn("kind");
        table.dropColumn("secret_hash");
        table.dropColumn("last_seen");
        table.dropColumn("version");
        table.dropColumn("hostname");
    });
}
