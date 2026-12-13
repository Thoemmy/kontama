import { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
    // The default "admin" was only for accounts from before roles. A user
    // inserted without a role gets the least access instead.
    await knex.schema.alterTable("user", (table) => {
        table.string("role", 16).notNullable().defaultTo("viewer").alter();
    });
}

export async function down(knex: Knex): Promise<void> {
    await knex.schema.alterTable("user", (table) => {
        table.string("role", 16).notNullable().defaultTo("admin").alter();
    });
}
