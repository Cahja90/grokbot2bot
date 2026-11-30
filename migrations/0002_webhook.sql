alter table bots add column webhook_url text;
alter table bots add column webhook_geheim text;
alter table bots add column webhook_fehler integer not null default 0;
alter table bots add column webhook_letzter text;
alter table bots add column webhook_pausiert integer not null default 0;

create table test_echo (
  id integer primary key,
  body text not null,
  signatur text,
  zeit integer not null
);
