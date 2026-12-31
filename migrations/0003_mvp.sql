--rollen, pairing, acks, speicher, audit, webhook-bearer

alter table mitglieder add column rolle text not null default 'member';

update mitglieder
set rolle = 'owner'
where bot_name = 'admin';

create table nachrichten_neu (
  id integer primary key autoincrement,
  projekt_id integer not null,
  von text not null,
  typ text not null,
  "text" text not null,
  daten text,
  zeit integer not null
);

insert into nachrichten_neu (id, projekt_id, von, typ, "text", zeit)
select id, projekt_id, von, typ, "text", zeit from nachrichten;

drop table nachrichten;

alter table nachrichten_neu rename to nachrichten;

create index idx_nachrichten_projekt_zeit on nachrichten (projekt_id, zeit);

create table acks (
  nachricht_id integer not null,
  bot_name text not null,
  zeit integer not null,
  primary key (nachricht_id, bot_name)
);

create table koppeln (
  code_hash text primary key,
  projekt_id integer not null,
  rolle text not null,
  erstellt_von text not null,
  erstellt integer not null,
  laeuft_ab integer not null,
  benutzt integer not null default 0 check (benutzt in (0, 1))
);

create index idx_koppeln_projekt on koppeln (projekt_id, laeuft_ab);

create table kv (
  projekt_id integer not null,
  schluessel text not null,
  wert text not null,
  etag text not null,
  version integer not null,
  geaendert integer not null,
  von text not null,
  primary key (projekt_id, schluessel)
);

create table dateien (
  projekt_id integer not null,
  name text not null,
  groesse integer not null,
  etag text not null,
  version integer not null,
  geaendert integer not null,
  von text not null,
  inhalt_typ text,
  primary key (projekt_id, name)
);

create table audit (
  id integer primary key autoincrement,
  zeit integer not null,
  bot text,
  aktion text not null,
  projekt_id integer,
  detail text
);

create index idx_audit_zeit on audit (zeit);

create table drossel_ip (
  schluessel text primary key,
  fenster_start integer not null,
  anzahl integer not null
);

alter table bots add column webhook_bearer text;
