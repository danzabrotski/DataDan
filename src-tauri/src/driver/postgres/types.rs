//! PostgreSQL types → [`TypeCategory`] and display names.

use tokio_postgres::types::{Kind, Type};

use crate::model::TypeCategory;

/// The category of a built-in type, by its `Type` constant.
fn builtin_category(ty: &Type) -> Option<TypeCategory> {
    use TypeCategory as C;
    let category = match *ty {
        Type::BOOL => C::Boolean,
        Type::INT2 | Type::INT4 | Type::INT8 | Type::OID | Type::XID | Type::XID8 | Type::CID => C::Integer,
        Type::FLOAT4 | Type::FLOAT8 => C::Float,
        Type::NUMERIC => C::Numeric,
        Type::MONEY => C::Money,
        Type::TEXT | Type::VARCHAR | Type::BPCHAR | Type::CHAR | Type::NAME | Type::UNKNOWN => C::Text,
        Type::UUID => C::Uuid,
        Type::JSON | Type::JSONB => C::Json,
        Type::XML => C::Xml,
        Type::BYTEA => C::Bytea,
        Type::DATE => C::Date,
        Type::TIME | Type::TIMETZ => C::Time,
        Type::TIMESTAMP => C::Timestamp,
        Type::TIMESTAMPTZ => C::Timestamptz,
        Type::INTERVAL => C::Interval,
        Type::INET | Type::CIDR | Type::MACADDR | Type::MACADDR8 => C::Network,
        Type::POINT | Type::LSEG | Type::PATH | Type::BOX | Type::POLYGON | Type::LINE | Type::CIRCLE => {
            C::Geometric
        }
        Type::BIT | Type::VARBIT => C::Bit,
        _ => return None,
    };
    Some(category)
}

/// The category of a column type as tokio-postgres resolved it (custom types
/// carry their kind: arrays, enums, ranges, domains).
pub fn category_of(ty: &Type) -> TypeCategory {
    if let Some(category) = builtin_category(ty) {
        return category;
    }
    match ty.kind() {
        Kind::Array(_) => TypeCategory::Array,
        Kind::Enum(_) => TypeCategory::Enum,
        Kind::Range(_) | Kind::Multirange(_) => TypeCategory::Range,
        Kind::Domain(base) => category_of(base),
        Kind::Simple if matches!(ty.name(), "citext") => TypeCategory::Text,
        _ => TypeCategory::Other,
    }
}

/// The category from catalog columns (`pg_type.typtype`, `typcategory`, and
/// `typbasetype` for domains) when the type may not be built in.
pub fn category_from_catalog(oid: u32, typtype: &str, typcategory: &str, base_oid: u32, name: &str) -> TypeCategory {
    if typtype == "d" && base_oid != 0 {
        if let Some(category) = Type::from_oid(base_oid).as_ref().and_then(builtin_category) {
            return category;
        }
    } else if let Some(category) = Type::from_oid(oid).as_ref().and_then(builtin_category) {
        return category;
    }
    if typtype == "e" {
        return TypeCategory::Enum;
    }
    if typtype == "r" || typtype == "m" {
        return TypeCategory::Range;
    }
    if name == "citext" {
        return TypeCategory::Text;
    }
    match typcategory {
        "A" => TypeCategory::Array,
        "B" => TypeCategory::Boolean,
        "E" => TypeCategory::Enum,
        "G" => TypeCategory::Geometric,
        "I" => TypeCategory::Network,
        "N" => TypeCategory::Numeric,
        "R" => TypeCategory::Range,
        "S" => TypeCategory::Text,
        "T" => TypeCategory::Interval,
        "V" => TypeCategory::Bit,
        _ => TypeCategory::Other,
    }
}

/// The name shown for a result column type: `int4`, `varchar`, `order_status`,
/// and arrays as `int4[]` rather than the internal `_int4`.
pub fn display_name(ty: &Type) -> String {
    match ty.kind() {
        Kind::Array(element) => format!("{}[]", element.name()),
        _ => ty.name().to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use TypeCategory as C;

    #[test]
    fn builtin_types() {
        let cases = [
            (Type::BOOL, C::Boolean),
            (Type::INT2, C::Integer),
            (Type::INT8, C::Integer),
            (Type::OID, C::Integer),
            (Type::FLOAT4, C::Float),
            (Type::NUMERIC, C::Numeric),
            (Type::MONEY, C::Money),
            (Type::NAME, C::Text),
            (Type::BPCHAR, C::Text),
            (Type::UUID, C::Uuid),
            (Type::JSONB, C::Json),
            (Type::XML, C::Xml),
            (Type::BYTEA, C::Bytea),
            (Type::DATE, C::Date),
            (Type::TIMETZ, C::Time),
            (Type::TIMESTAMP, C::Timestamp),
            (Type::TIMESTAMPTZ, C::Timestamptz),
            (Type::INTERVAL, C::Interval),
            (Type::INT4_ARRAY, C::Array),
            (Type::TEXT_ARRAY, C::Array),
            (Type::INET, C::Network),
            (Type::MACADDR8, C::Network),
            (Type::POLYGON, C::Geometric),
            (Type::INT4_RANGE, C::Range),
            (Type::TSTZMULTI_RANGE, C::Range),
            (Type::VARBIT, C::Bit),
            (Type::TS_VECTOR, C::Other),
            (Type::REGCLASS, C::Other),
        ];
        for (ty, expected) in cases {
            assert_eq!(category_of(&ty), expected, "{}", ty.name());
        }
    }

    #[test]
    fn custom_types() {
        let mood = Type::new("mood".into(), 90001, Kind::Enum(vec!["ok".into()]), "public".into());
        assert_eq!(category_of(&mood), C::Enum);
        let email = Type::new("email".into(), 90002, Kind::Domain(Type::TEXT), "public".into());
        assert_eq!(category_of(&email), C::Text);
        let citext = Type::new("citext".into(), 90003, Kind::Simple, "public".into());
        assert_eq!(category_of(&citext), C::Text);
        let moods = Type::new("_mood".into(), 90004, Kind::Array(mood), "public".into());
        assert_eq!(category_of(&moods), C::Array);
        assert_eq!(display_name(&moods), "mood[]");
        assert_eq!(display_name(&Type::INT4_ARRAY), "int4[]");
        assert_eq!(display_name(&Type::TIMESTAMPTZ), "timestamptz");
    }

    #[test]
    fn catalog_types() {
        assert_eq!(category_from_catalog(23, "b", "N", 0, "int4"), C::Integer);
        assert_eq!(category_from_catalog(90001, "e", "E", 0, "mood"), C::Enum);
        assert_eq!(category_from_catalog(90002, "d", "S", 25, "email"), C::Text);
        assert_eq!(category_from_catalog(90005, "d", "E", 90001, "mood_domain"), C::Enum);
        assert_eq!(category_from_catalog(90006, "b", "A", 0, "_mood"), C::Array);
        assert_eq!(category_from_catalog(90007, "r", "R", 0, "floatrange"), C::Range);
        assert_eq!(category_from_catalog(90008, "b", "S", 0, "citext"), C::Text);
        assert_eq!(category_from_catalog(90009, "c", "C", 0, "address"), C::Other);
        assert_eq!(category_from_catalog(16, "b", "B", 0, "bool"), C::Boolean);
    }
}
