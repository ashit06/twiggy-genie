CREATE TABLE "group_cart_shares" (
	"group_id" text NOT NULL,
	"dish_id" text NOT NULL,
	"user_id" text NOT NULL,
	"quantity" integer NOT NULL,
	CONSTRAINT "group_cart_shares_group_id_dish_id_user_id_pk" PRIMARY KEY("group_id","dish_id","user_id"),
	CONSTRAINT "group_cart_shares_quantity_check" CHECK ("group_cart_shares"."quantity" BETWEEN 1 AND 50)
);
--> statement-breakpoint
CREATE TABLE "group_members" (
	"id" text PRIMARY KEY NOT NULL,
	"group_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"display_name" text NOT NULL,
	"joined_at" timestamp with time zone NOT NULL,
	"left_at" timestamp with time zone,
	"left_reason" text,
	CONSTRAINT "group_members_group_user_unique" UNIQUE("group_id","user_id"),
	CONSTRAINT "group_members_role_check" CHECK ("group_members"."role" IN ('host', 'guest')),
	CONSTRAINT "group_members_left_reason_check" CHECK ("group_members"."left_reason" IS NULL OR "group_members"."left_reason" IN ('left', 'removed', 'closed', 'placed', 'expired'))
);
--> statement-breakpoint
CREATE TABLE "group_orders" (
	"id" text PRIMARY KEY NOT NULL,
	"host_user_id" text NOT NULL,
	"code_hash" text NOT NULL,
	"restaurant_id" text,
	"status" text NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"order_id" text,
	CONSTRAINT "group_orders_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "group_orders_status_check" CHECK ("group_orders"."status" IN ('open', 'closed', 'placed'))
);
--> statement-breakpoint
ALTER TABLE "confirmations" ADD COLUMN "group_stamp" text;--> statement-breakpoint
ALTER TABLE "group_cart_shares" ADD CONSTRAINT "group_cart_shares_group_id_group_orders_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."group_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_cart_shares" ADD CONSTRAINT "group_cart_shares_dish_id_dishes_id_fk" FOREIGN KEY ("dish_id") REFERENCES "public"."dishes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_cart_shares" ADD CONSTRAINT "group_cart_shares_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_group_id_group_orders_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."group_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_orders" ADD CONSTRAINT "group_orders_host_user_id_users_id_fk" FOREIGN KEY ("host_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_orders" ADD CONSTRAINT "group_orders_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_orders" ADD CONSTRAINT "group_orders_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "group_members_one_live_group" ON "group_members" USING btree ("user_id") WHERE "group_members"."left_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "group_orders_one_open_per_host" ON "group_orders" USING btree ("host_user_id") WHERE "group_orders"."status" = 'open';