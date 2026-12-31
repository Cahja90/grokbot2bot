--widerruf und bearer für grok-bot-routinen
alter table bots add column widerrufen integer not null default 0;
alter table bots add column webhook_bearer text;

--inhaber darf pairing-codes für das projekt erzeugen
alter table mitglieder add column rolle text not null default 'mitglied';
update mitglieder set rolle = 'inhaber' where bot_name = 'admin';

--neue nachrichtentypen und strukturierte daten
create table nachrichten_neu (
  id integer primary key autoincrement,
  projekt_id integer not null,
  von text not null,
  typ text not null check (typ in (
    'status', 'info', 'aufgabe', 'ergebnis',
    'step', 'question', 'answer', 'file'
  )),
  "text" text not null,
  zeit integer not null,
  daten text,
  schema_nr integer not null default 1
);

insert into nachrichten_neu (id, projekt_id, von, typ, "text", zeit, daten, schema_nr)
select id, projekt_id, von, typ, "text", zeit, null, 1 from nachrichten;

drop table nachrichten;
alter table nachrichten_neu rename to nachrichten;
create index idx_nachrichten_projekt_zeit on nachrichten (projekt_id, zeit);

create table acks (
  nachricht_id integer not null,
  bot_name text not null,
  status text not null check (status in ('empfangen', 'gelesen')),
  zeit integer not null,
  primary key (nachricht_id, bot_name)
);

create table kopplung (
  id integer primary key autoincrement,
  code_hash text not null unique,
  projekt_id integer not null,
  bot_name text not null,
  erstellt_von text not null,
  erstellt integer not null,
  laeuft_ab integer not null,
  benutzt integer,
  versuche integer not null default 0
);

create index idx_kopplung_projekt on kopplung (projekt_id);
create index idx_kopplung_offen on kopplung (projekt_id, benutzt, laeuft_ab);

create table audit (
  id integer primary key autoincrement,
  zeit integer not null,
  akteur text,
  aktion text not null,
  ziel text,
  details text
);

create index idx_audit_zeit on audit (zeit);

alter table test_echo add column hat_bearer integer not null default 0;
