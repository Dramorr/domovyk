"""Анкета об'єкта та рівень її заповненості (FR-PRP-8, ADR 0003). Чиста логіка без I/O.

Поля зібрано з фільтрів ЛУН, DIM.RIA й OLX (листопад 2026) і доповнено тим, що
на тих платформах власники пишуть лише в описі: комуналка взимку й улітку,
що працює під час блекауту, лічильники. Версія анкети — `PROFILE_VERSION`:
анкета ще не фінальна, поля додаватимуться.

Чому це відсіює ріелторів: посередник із десятками об'єктів не знає (і не хоче
заповнювати) деталей кожної квартири — скільки платили за КП узимку, чи є
окремий лічильник тепла, що працює при відключеннях. Власник знає.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from enum import StrEnum

PROFILE_VERSION = 6  # 2: «інше» зі своїм варіантом; 3: чотири типи будинку, без «Стін»;
# 4: без року, житлової площі й висоти стелі, ліфт — у «Про будинок», три планування;
# 5: без поверховості й «Гарячої води»; котел, бойлер і колонка — у «Зручностях»;
# 6: автономія під час блекауту — вільний текст, не входить у заповненість (ADR 0041)


# --------------------------------------------------------------- будинок


class BuildingType(StrEnum):
    """Тип будинку — чотири впізнавані епохи, без серій і матеріалу стін.

    Орендарю важить, що з цього випливає (стелі, тепло, шум, ремонти в під'їзді),
    а не «чешка» це чи «совмін»: дрібні серії плутали людей і не допомагали в пошуку.
    """

    OLD = "old"  # старий фонд: австрійка, польська, до 1939
    SOVIET = "soviet"  # радянський: сталінка, хрущовка, чешка, панелька, гостинка
    NEW_BUILD = "new_build"
    PRIVATE_HOUSE = "private_house"


# Версія 2 і раніше мала дрібні серії — зводимо їх до епох; «інше» стає «не вказано».
_LEGACY_BUILDING_TYPE = {
    "austrian_polish": BuildingType.OLD,
    "stalinka": BuildingType.SOVIET,
    "khrushchovka": BuildingType.SOVIET,
    "czech": BuildingType.SOVIET,
    "soviet_panel": BuildingType.SOVIET,
    "gostynka": BuildingType.SOVIET,
}


_LEGACY_LAYOUT = {
    "mixed": "adjacent",  # суміжно-роздільне — суміжні таки є
    "kitchen_studio": "studio",
}


def upgrade_details(raw: Mapping[str, object] | None) -> dict[str, object]:
    """Анкета старої версії з БД → поточна: зведені варіанти й перенесені поля.

    Прибрані поля (рік, житлова площа, висота стелі, стіни) лишаються в словнику —
    їх відкидає читач, бо в анкеті їх більше немає.
    """
    data = dict(raw or {})
    if "building_type" in data:
        data["building_type"] = upgrade_building_type(data["building_type"])
    layout = data.get("layout")
    if layout is not None and layout not in Layout.__members__.values():
        data["layout"] = _LEGACY_LAYOUT.get(layout) if isinstance(layout, str) else None
    # Ліфт був окремим «так / ні» — тепер плитка в «Про будинок».
    elevator = data.pop("has_elevator", None)
    if elevator is True:
        features = data.get("building_features")
        current = list(features) if isinstance(features, list) else []
        if "elevator" not in current:
            current.insert(0, "elevator")
        data["building_features"] = current
    # Блекаут був двома переліками — тепер власник описує своїми словами.
    old = _blackout_text(data.pop("apartment_backup_power", None), data.pop("blackout_ready", None))
    if old and not data.get("blackout"):
        data["blackout"] = old
    return data


_LEGACY_BACKUP_POWER = {
    "power_station": "зарядна станція",
    "inverter": "інвертор з акумулятором",
    "generator": "генератор",
}
_LEGACY_BLACKOUT_READY = {
    "elevator": "ліфт",
    "water": "вода",
    "heating": "опалення",
    "internet": "інтернет",
    "lighting": "світло в під'їзді",
}


def _blackout_text(power: object, ready: object) -> str | None:
    """Відповіді версії 5 — реченнями: далі це вже текст власника, він його править."""
    parts = []
    if isinstance(power, str) and power in _LEGACY_BACKUP_POWER:
        parts.append(f"У квартирі є {_LEGACY_BACKUP_POWER[power]}.")
    works = [_LEGACY_BLACKOUT_READY[x] for x in _items(ready) if x in _LEGACY_BLACKOUT_READY]
    if works:
        parts.append(f"Без світла в будинку працює: {', '.join(works)}.")
    return " ".join(parts) or None


def _items(value: object) -> list[object]:
    return list(value) if isinstance(value, list) else []


def upgrade_building_type(value: object) -> object:
    """Старе значення типу будинку з БД → нове. Невідоме (зокрема «other») → None."""
    if value is None or value in BuildingType.__members__.values():
        return value
    if isinstance(value, str):
        return _LEGACY_BUILDING_TYPE.get(value)
    return None


class Parking(StrEnum):
    NONE = "none"
    STREET = "street"
    YARD = "yard"  # у дворі / на закритій території
    UNDERGROUND = "underground"
    GARAGE = "garage"


class Shelter(StrEnum):
    """Укриття (як на ЛУН): у будинку чи поруч."""

    NONE = "none"
    BASEMENT = "basement"
    UNDERGROUND_PARKING = "underground_parking"
    DEDICATED = "dedicated"  # спеціалізоване укриття в будинку / ЖК
    NEARBY = "nearby"  # громадське укриття поруч (до ~5 хв)


# --------------------------------------------------------- квартира, стан


class Layout(StrEnum):
    """Планування — три зрозумілі варіанти замість ріелторських шести."""

    SEPARATE = "separate"  # усі кімнати ізольовані
    ADJACENT = "adjacent"  # є суміжні / прохідні
    STUDIO = "studio"  # студія або кухня-вітальня


class BathroomType(StrEnum):
    SEPARATE = "separate"
    COMBINED = "combined"
    SEVERAL = "several"


class Repair(StrEnum):
    """Стан (як на OLX/DIM.RIA)."""

    DESIGNER = "designer"
    EURO = "euro"
    COSMETIC = "cosmetic"
    LIVABLE = "livable"  # житловий стан
    NEEDS_REPAIR = "needs_repair"


class Furnishing(StrEnum):
    NONE = "none"
    PARTIAL = "partial"
    FULL = "full"


class WindowsView(StrEnum):
    YARD = "yard"
    STREET = "street"
    BOTH = "both"


# ------------------------------------------------------ інженерія й комуналка


class Heating(StrEnum):
    CENTRAL = "central"  # місто (Львівтеплоенерго)
    BUILDING_BOILER = "building_boiler"  # котельня будинку / ЖК («автономне»)
    INDIVIDUAL_GAS = "individual_gas"  # свій газовий котел
    INDIVIDUAL_ELECTRIC = "individual_electric"
    OTHER = "other"


class Stove(StrEnum):
    GAS = "gas"
    ELECTRIC = "electric"
    INDUCTION = "induction"


class Internet(StrEnum):
    NONE = "none"
    CABLE = "cable"
    FIBER = "fiber"  # оптика (працює довше при блекауті)
    MOBILE = "mobile"


class PetsPolicy(StrEnum):
    """Детальніше за «так/ні» (як на OLX): власник одразу каже, кого можна."""

    NO = "no"
    CATS = "cats"  # лише в старих орендах; квартирам більше не пропонуємо (ADR 0042)
    SMALL_DOGS = "small_dogs"  # до 10 кг
    ANY = "any"
    DISCUSS = "discuss"


class ChildrenPolicy(StrEnum):
    YES = "yes"
    NO = "no"
    DISCUSS = "discuss"


# --------------------------------------------------- переліки (множинний вибір)


class Appliance(StrEnum):
    FRIDGE = "fridge"
    WASHING_MACHINE = "washing_machine"
    DRYER = "dryer"
    DISHWASHER = "dishwasher"
    OVEN = "oven"
    MICROWAVE = "microwave"
    HOB = "hob"  # варильна поверхня
    HOOD = "hood"
    KETTLE = "kettle"
    COFFEE_MACHINE = "coffee_machine"
    TV = "tv"
    VACUUM = "vacuum"
    IRON = "iron"


class Comfort(StrEnum):
    AIR_CONDITIONER = "air_conditioner"
    FLOOR_HEATING = "floor_heating"
    WATER_FILTER = "water_filter"
    BATHTUB = "bathtub"
    SHOWER = "shower"
    WARDROBE_ROOM = "wardrobe_room"  # гардеробна
    STORAGE_ROOM = "storage_room"  # комора
    WORKSPACE = "workspace"  # робоче місце
    SECURITY_DOOR = "security_door"  # броньовані двері
    ALARM = "alarm"  # сигналізація
    # тепло й вода — з версії 5, замість питання «Гаряча вода»
    HEATING_BOILER = "heating_boiler"  # котел
    WATER_HEATER = "water_heater"  # бойлер
    GAS_WATER_HEATER = "gas_water_heater"  # газова колонка
    TOWEL_WARMER = "towel_warmer"  # рушникосушка
    FIREPLACE = "fireplace"
    MOSQUITO_NETS = "mosquito_nets"


class BuildingFeature(StrEnum):
    ELEVATOR = "elevator"  # до версії 4 — окреме питання has_elevator
    CLOSED_TERRITORY = "closed_territory"
    VIDEO_SURVEILLANCE = "video_surveillance"
    CONCIERGE = "concierge"
    PLAYGROUND = "playground"
    BICYCLE_STORAGE = "bicycle_storage"
    INTERCOM = "intercom"


class Accessibility(StrEnum):
    """Безбар'єрність (DIM.RIA)."""

    STEP_FREE_ENTRANCE = "step_free_entrance"
    WIDE_DOORS = "wide_doors"  # двері ширше 90 см
    STEP_FREE_SHOWER = "step_free_shower"
    GRAB_BARS = "grab_bars"
    STEP_FREE_SHELTER = "step_free_shelter"


class Meter(StrEnum):
    """Окремі лічильники квартири — потрібні для комуналки (M5)."""

    ELECTRICITY = "electricity"
    WATER = "water"
    GAS = "gas"
    HEAT = "heat"


# ------------------------------------------------------ рівень заповненості


class Section(StrEnum):
    BASICS = "basics"
    BUILDING = "building"
    APARTMENT = "apartment"
    UTILITIES = "utilities"
    EQUIPMENT = "equipment"
    COMFORT = "comfort"


@dataclass(frozen=True)
class FieldWeight:
    key: str
    section: Section
    weight: int
    important: bool = False  # «важливе питання»: показуємо першим у списку незаповненого


# Вага = наскільки відповідь допомагає орендарю вирішити й наскільки її знає лише
# власник. Важливі питання — ті, про які орендарі питають першими і які ріелтор
# зазвичай не знає. Базові поля (кімнати, площа, поверх) — з картки об'єкта.
FIELDS: tuple[FieldWeight, ...] = (
    # базове
    FieldWeight("rooms", Section.BASICS, 2),
    FieldWeight("area_total", Section.BASICS, 3, important=True),
    FieldWeight("floor", Section.BASICS, 2),
    FieldWeight("description", Section.BASICS, 3),
    # будинок
    FieldWeight("building_type", Section.BUILDING, 2),
    FieldWeight("parking", Section.BUILDING, 1),
    FieldWeight("shelter", Section.BUILDING, 4, important=True),
    FieldWeight("building_features", Section.BUILDING, 2),  # тут і ліфт
    # квартира
    FieldWeight("area_kitchen", Section.APARTMENT, 1),
    FieldWeight("layout", Section.APARTMENT, 2),
    FieldWeight("bathroom", Section.APARTMENT, 2),
    FieldWeight("balconies", Section.APARTMENT, 1),
    FieldWeight("windows_view", Section.APARTMENT, 1),
    FieldWeight("repair", Section.APARTMENT, 3, important=True),
    FieldWeight("first_rental", Section.APARTMENT, 1),
    # комуналка
    FieldWeight("heating", Section.UTILITIES, 4, important=True),
    FieldWeight("meters", Section.UTILITIES, 3, important=True),
    FieldWeight("utilities_winter_uah", Section.UTILITIES, 4, important=True),
    FieldWeight("utilities_summer_uah", Section.UTILITIES, 3, important=True),
    # Автономія під час блекауту не рахується: немає її — власник просто пропускає поле.
    # обладнання
    FieldWeight("furnishing", Section.EQUIPMENT, 3, important=True),
    FieldWeight("stove", Section.EQUIPMENT, 2),  # плита й інтернет — зручності, не комуналка
    FieldWeight("internet", Section.EQUIPMENT, 2),
    FieldWeight("appliances", Section.EQUIPMENT, 3),
    FieldWeight("comfort", Section.COMFORT, 2),
    FieldWeight("accessibility", Section.COMFORT, 1),
)
FIELD_KEYS = frozenset(f.key for f in FIELDS)
DESCRIPTION_MIN = 80  # опис коротший — не рахується: «здам квартиру» нічого не каже


class CompletenessLevel(StrEnum):
    LOW = "low"
    MEDIUM = "medium"
    HIGH = "high"


@dataclass(frozen=True)
class Completeness:
    percent: int
    level: CompletenessLevel
    publishable: bool  # досягнуто мінімуму для оголошення
    answered: int
    total: int
    missing_important: tuple[str, ...]
    sections: dict[str, int]  # відсоток по розділах


def is_answered(key: str, value: object) -> bool:
    """None — «не відповів». False, 0 і порожній перелік — це відповідь («ні»/«нічого»)."""
    if value is None:
        return False
    if key == "description":
        return isinstance(value, str) and len(value.strip()) >= DESCRIPTION_MIN
    return not (isinstance(value, str) and not value.strip())


def completeness(
    answers: Mapping[str, object],
    *,
    medium_from: int,
    high_from: int,
    publish_from: int = 0,
) -> Completeness:
    """Рівень заповненості анкети. Пороги — з конфігурації (не з коду)."""
    total_weight = sum(f.weight for f in FIELDS)
    got = 0
    answered = 0
    missing: list[str] = []
    section_total: dict[str, int] = {}
    section_got: dict[str, int] = {}
    for f in FIELDS:
        section_total[f.section] = section_total.get(f.section, 0) + f.weight
        if is_answered(f.key, answers.get(f.key)):
            got += f.weight
            answered += 1
            section_got[f.section] = section_got.get(f.section, 0) + f.weight
        elif f.important:
            missing.append(f.key)
    percent = round(100 * got / total_weight)
    if percent >= high_from:
        level = CompletenessLevel.HIGH
    elif percent >= medium_from:
        level = CompletenessLevel.MEDIUM
    else:
        level = CompletenessLevel.LOW
    sections = {s: round(100 * section_got.get(s, 0) / w) for s, w in section_total.items()}
    return Completeness(
        percent, level, percent >= publish_from, answered, len(FIELDS), tuple(missing), sections
    )


# ------------------------------------------------- контакти в тексті (правило 9)

# Телефон: 9+ цифр поспіль, можна з пробілами, дужками, дефісами, «+».
_PHONE_RE = re.compile(r"(?<!\d)(?:\+?\d[\s()\-.]*){9,}(?!\d)")
_LINK_RE = re.compile(
    r"(?:https?://|www\.|t\.me/|\b[\w-]+\.(?:com|ua|net|org|me|info|io)\b)", re.IGNORECASE
)
_HANDLE_RE = re.compile(r"(?<![\w.])@[A-Za-z][\w]{3,}")
_EMAIL_RE = re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+")


def find_contacts(text: str) -> list[str]:
    """Що в тексті схоже на контакт: phone, link, handle, email. Порожньо — чисто.

    Контакти відкриваються лише після схвалення заявки (правило 9), тому в описі
    їх бути не може: це жорстка заборона, а не «сигнал» для модератора.
    """
    found = []
    if _PHONE_RE.search(text):
        found.append("phone")
    rest = _EMAIL_RE.sub(" ", text)  # пошту рахуємо окремо, а не як посилання чи нік
    if _LINK_RE.search(rest):
        found.append("link")
    if rest != text:
        found.append("email")
    elif _HANDLE_RE.search(text):
        found.append("handle")
    return found
