-- Deleting an account takes its settings along. A used signup code stays
-- used: redeemed_at is kept, only the link to the person goes.
alter table user_settings drop constraint if exists user_settings_user_id_fkey;
alter table user_settings add constraint user_settings_user_id_fkey
  foreign key (user_id) references auth.users(id) on delete cascade;
update beta_codes set redeemed_at = now()
where redeemed_by is not null and redeemed_at is null;
alter table beta_codes drop constraint if exists beta_codes_redeemed_by_fkey;
alter table beta_codes add constraint beta_codes_redeemed_by_fkey
  foreign key (redeemed_by) references auth.users(id) on delete set null;
