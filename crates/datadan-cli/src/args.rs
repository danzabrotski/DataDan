use clap::{Args, Parser, Subcommand, ValueEnum};
use clap_complete::Shell;
use datadan_core::driver::ObjectRef;
use datadan_core::model::ObjectKind;
use std::path::PathBuf;

#[derive(Parser)]
#[command(name="datadan",bin_name="datadan",version,about="Inspect approved DataDan connections without opening Desktop.",
    color=clap::ColorChoice::Never,
    after_help="Examples:\n  datadan connections list --json\n  datadan describe sales.orders -c Local\n  datadan query -c Local 'SELECT current_date' --json")]
pub struct Cli {
    /// Emit one versioned JSON document for data commands.
    #[arg(long, global = true)]
    pub json: bool,
    #[command(subcommand)]
    pub command: Command,
}

#[derive(Subcommand)]
pub enum Command {
    /// List projects containing approved connections.
    Projects {
        #[command(subcommand)]
        action: List,
    },
    /// List approved connection IDs and saved database names.
    Connections {
        #[command(subcommand)]
        action: Connections,
    },
    /// List schemas in the approved database.
    Schemas(Target),
    /// List tables, views, routines and other objects in a schema.
    Objects {
        schema: String,
        #[command(flatten)]
        target: Target,
    },
    /// Show columns, keys, indexes and DDL for a qualified object.
    Describe(Object),
    /// Inspect indexes on a table.
    Indexes(Object),
    /// Show incoming and outgoing foreign keys.
    Relationships(Object),
    /// Execute one read-only SQL statement.
    #[command(
        after_help = "Examples:\n  datadan query -c Local --file report.sql --json\n  echo 'SELECT 1' | datadan query -c Local"
    )]
    Query {
        #[command(flatten)]
        target: Target,
        /// SQL string. Omit or use - to read standard input.
        #[arg(conflicts_with = "file")]
        sql: Option<String>,
        /// Read UTF-8 SQL from a file or - for standard input.
        #[arg(short, long)]
        file: Option<PathBuf>,
        /// Maximum returned rows (1–10000).
        #[arg(long, default_value_t=1000,value_parser=clap::value_parser!(u32).range(1..=10000))]
        max_rows: u32,
        /// Maximum encoded output in bytes, including headers and metadata.
        #[arg(long,default_value_t=8388608,value_parser=clap::value_parser!(u32).range(1..=8388608))]
        max_bytes: u32,
    },
    /// Print a completion script for your shell.
    Completions { shell: Shell },
    /// Launch the Desktop installation that contains this CLI.
    App,
}

#[derive(Subcommand)]
pub enum List {
    List,
}
#[derive(Subcommand)]
pub enum Connections {
    List {
        /// Filter by project ID or exact name.
        #[arg(short, long)]
        project: Option<String>,
    },
}

#[derive(Args)]
pub struct Target {
    /// Saved connection ID or unambiguous exact name.
    #[arg(short, long)]
    pub connection: String,
    /// Project ID or exact name.
    #[arg(short, long)]
    pub project: Option<String>,
    /// Require this saved database name.
    #[arg(short, long)]
    pub database: Option<String>,
    /// Overall deadline in milliseconds.
    #[arg(long,default_value_t=30000,value_parser=clap::value_parser!(u64).range(1..=300000))]
    pub timeout_ms: u64,
}

#[derive(Args)]
pub struct Object {
    /// Qualified name, for example sales.orders.
    #[arg(value_name = "SCHEMA.NAME")]
    pub object: String,
    #[command(flatten)]
    pub target: Target,
    /// Use routine or enum lookup instead of relation lookup.
    #[arg(long, value_enum, default_value = "relation")]
    pub kind: Kind,
    /// Identity argument types for overloaded routines.
    #[arg(long)]
    pub signature: Option<String>,
}
#[derive(Clone, ValueEnum)]
pub enum Kind {
    Relation,
    Function,
    Procedure,
    Enum,
}

impl Object {
    pub fn reference(&self) -> Option<ObjectRef> {
        let (schema, name) = self.object.split_once('.')?;
        if schema.is_empty() || name.is_empty() {
            return None;
        }
        Some(ObjectRef {
            schema: schema.into(),
            name: name.into(),
            signature: self.signature.clone(),
            kind: match self.kind {
                Kind::Relation => ObjectKind::Table,
                Kind::Function => ObjectKind::Function,
                Kind::Procedure => ObjectKind::Procedure,
                Kind::Enum => ObjectKind::Enum,
            },
        })
    }
}
