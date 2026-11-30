create table bots (
  name text primary key,
  key_hash text not null unique,
  rolle text not null check (rolle in ('admin', 'bot')),
  gesperrt integer not null default 0 check (gesperrt in (0, 1))
);

create table projekte (
  id integer primary key autoincrement,
  name text not null,
  erstellt integer not null
);

create table mitglieder (
  projekt_id integer not null,
  bot_name text not null,
  primary key (projekt_id, bot_name)
);

create table nachrichten (
  id integer primary key autoincrement,
  projekt_id integer not null,
  von text not null,
  typ text not null check (typ in ('status', 'info', 'aufgabe', 'ergebnis')),
  "text" text not null,
  zeit integer not null
);

create index idx_nachrichten_projekt_zeit on nachrichten (projekt_id, zeit);

create table drossel (
  bot_name text primary key,
  fenster_start integer not null,
  anzahl integer not null
);
