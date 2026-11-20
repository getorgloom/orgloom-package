public with sharing class OrgLoomUserDirectory {
    // Callers may know a User ID from a private app record. Resolve any identity
    // shown to the caller through Salesforce's user sharing and field permissions.
    public static Map<Id,User> visibleNames(Set<Id> ids) {
        if(ids.isEmpty() || !User.SObjectType.getDescribe().isAccessible() || !User.Name.getDescribe().isAccessible())
            return new Map<Id,User>();
        return new Map<Id,User>([SELECT Id,Name FROM User WHERE Id IN :ids WITH USER_MODE]);
    }
}
